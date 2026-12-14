import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/session';
import AuthForm from '@/components/AuthForm';
import { safeNext } from '@/components/format';

export const metadata = { title: 'Create account · Chat' };

export default async function RegisterPage({ searchParams }) {
  const { next } = await searchParams;
  if (await currentUser()) redirect(safeNext(next));
  return <AuthForm mode="register" next={next} />;
}
