import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/session';
import JoinCard from '@/components/JoinCard';

export const metadata = { title: 'Join group · Chat' };

// A group invite link: signed-in people see the group and a Join button; others sign in first and come back here.
export default async function JoinPage({ params }) {
  const { code } = await params;
  if (!(await currentUser())) redirect(`/login?next=${encodeURIComponent(`/join/${code}`)}`);
  return <JoinCard code={code} />;
}
