// Unit tests for the browser's end-to-end encryption (components/crypto.js), run in Node's WebCrypto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  authSecret,
  createIdentity,
  openIdentity,
  rewrapIdentity,
  encryptMessage,
  decryptMessage,
  decryptFile,
  safetyNumber,
  toB64,
  fromB64,
} from '../components/crypto.js';

const people = await Promise.all(['alice', 'bob', 'carol', 'eve'].map(async (id) => ({ id, ...(await createIdentity(`${id}-password`)) })));
const [alice, bob, carol, eve] = people;
const asMember = (p) => ({ id: p.id, publicKey: p.bundle.publicKey });
const group = [alice, bob, carol].map(asMember);

const readAs = (person, envelope) =>
  decryptMessage({ envelope, myId: person.id, privateKey: person.privateKey, senderPublicKey: alice.bundle.publicKey });

test('auth secret is deterministic and ignores email case and spaces', async () => {
  const a = await authSecret('Ann@Example.com ', 'correct horse');
  assert.equal(a, await authSecret('ann@example.com', 'correct horse'));
  assert.equal(fromB64(a).length, 32);
  assert.notEqual(a, await authSecret('ann@example.com', 'correct horse!'));
  assert.notEqual(a, await authSecret('bob@example.com', 'correct horse'));
});

test('identity bundle has the contract shape and opens with its password', async () => {
  const { bundle } = alice;
  assert.equal(fromB64(bundle.publicKey).length, 65);
  assert.equal(fromB64(bundle.keySalt).length, 16);
  assert.equal(fromB64(bundle.keyIv).length, 12);
  const key = await openIdentity('alice-password', bundle);
  assert.equal(key.extractable, false);
  assert.deepEqual(key.usages, ['deriveBits']);
});

test('a wrong password does not open the identity', async () => {
  await assert.rejects(openIdentity('wrong', alice.bundle), /not correct/);
});

test('a message for 3 members is readable by each of them and by nobody else', async () => {
  const payload = { text: 'Hello group' };
  const { envelope } = await encryptMessage({ payload, members: group, privateKey: alice.privateKey });
  assert.equal(envelope.v, 1);
  assert.deepEqual(Object.keys(envelope.keys).sort(), ['alice', 'bob', 'carol']);
  for (const p of [alice, bob, carol]) assert.deepEqual((await readAs(p, envelope)).payload, payload);
  await assert.rejects(readAs(eve, envelope));
  // Even holding someone else's wrapped key, an outsider cannot unwrap it.
  await assert.rejects(readAs(eve, { ...envelope, keys: { eve: envelope.keys.bob } }));
});

test('a reopened identity reads what was sent to it', async () => {
  const { envelope } = await encryptMessage({ payload: { text: 'hi' }, members: group, privateKey: alice.privateKey });
  const privateKey = await openIdentity('bob-password', bob.bundle);
  const { payload } = await decryptMessage({ envelope, myId: 'bob', privateKey, senderPublicKey: alice.bundle.publicKey });
  assert.equal(payload.text, 'hi');
});

test('a tampered ciphertext is refused', async () => {
  const { envelope } = await encryptMessage({ payload: { text: 'pay 10' }, members: group, privateKey: alice.privateKey });
  const ct = fromB64(envelope.ct);
  ct[0] ^= 1;
  await assert.rejects(readAs(bob, { ...envelope, ct: toB64(ct) }));
});

test('a file round-trips with the message key and its iv in the payload', async () => {
  const bytes = new Uint8Array(200000).map((_, i) => i % 251);
  const payload = { file: { name: 'a.bin', mimeType: 'application/octet-stream', size: bytes.length } };
  const sent = await encryptMessage({ payload, file: bytes.buffer, members: group, privateKey: alice.privateKey });
  assert.equal(fromB64(sent.payload.file.iv).length, 12);
  assert.notDeepEqual(sent.encryptedFile.subarray(0, 16), bytes.subarray(0, 16));
  const { payload: got, key } = await readAs(carol, sent.envelope);
  assert.equal(got.file.iv, sent.payload.file.iv);
  const plain = new Uint8Array(await decryptFile(key, got.file.iv, sent.encryptedFile));
  assert.deepEqual(plain, bytes);
});

test('re-encrypting with the same message key keeps an uploaded file readable', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const first = await encryptMessage({ payload: { file: { name: 'x' } }, file: bytes, members: group, privateKey: alice.privateKey });
  const { payload, key } = await readAs(alice, first.envelope);
  const edited = await encryptMessage({ payload: { ...payload, text: 'caption' }, members: group, privateKey: alice.privateKey, key });
  const read = await readAs(bob, edited.envelope);
  assert.equal(read.payload.text, 'caption');
  assert.deepEqual(new Uint8Array(await decryptFile(read.key, read.payload.file.iv, first.encryptedFile)), bytes);
});

test('safety number is the same from both sides: 12 groups of 5 digits', async () => {
  const ab = await safetyNumber(alice.bundle.publicKey, bob.bundle.publicKey);
  assert.equal(ab, await safetyNumber(bob.bundle.publicKey, alice.bundle.publicKey));
  assert.match(ab, /^\d{5}( \d{5}){11}$/);
  assert.notEqual(ab, await safetyNumber(alice.bundle.publicKey, carol.bundle.publicKey));
});

test('base64 helpers handle large buffers', () => {
  const big = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 7) % 256);
  assert.deepEqual(fromB64(toB64(big)), big);
});

test('rewrapping with a new password keeps the key; the old password stops working', async () => {
  const bundle = await rewrapIdentity('carol-password', 'new carol password', carol.bundle);
  assert.equal(bundle.publicKey, carol.bundle.publicKey);
  await assert.rejects(openIdentity('carol-password', bundle), /not correct/);
  await assert.rejects(rewrapIdentity('wrong', 'x', carol.bundle), /not correct/);
  const privateKey = await openIdentity('new carol password', bundle);
  const { envelope } = await encryptMessage({ payload: { text: 'still yours' }, members: group, privateKey: alice.privateKey });
  const { payload } = await decryptMessage({ envelope, myId: 'carol', privateKey, senderPublicKey: alice.bundle.publicKey });
  assert.equal(payload.text, 'still yours');
});

test("the server's checks accept the browser's envelope and key bundle", async () => {
  const { checkEnvelope, checkKeyBundle } = await import('../lib/e2ee.js');
  const { envelope } = await encryptMessage({ payload: { text: 'x'.repeat(1000) }, members: group, privateKey: alice.privateKey });
  assert.doesNotThrow(() => checkEnvelope(envelope, ['alice', 'bob', 'carol']));
  assert.throws(() => checkEnvelope(envelope, ['alice', 'bob']), (err) => err.status === 409);
  assert.deepEqual(checkKeyBundle(alice.bundle), alice.bundle);
});
