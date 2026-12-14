import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/session';
import { selfUser } from '@/lib/chat';
import ChatApp from '@/components/ChatApp';

export default async function ChatPage() {
  const user = await currentUser();
  if (!user) redirect('/login');
  return <ChatApp initialMe={selfUser(user)} />;
}
