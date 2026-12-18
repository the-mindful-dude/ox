import { redirect } from "next/navigation";
import { getCurrentSession } from "@/lib/session";
import { InviteAcceptance } from "@/components/workspace/invite-acceptance";

export const dynamic = "force-dynamic";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) redirect("/sign-in");
  const session = await getCurrentSession();
  if (!session) redirect(`/sign-in?callbackURL=${encodeURIComponent(`/invite/${token}`)}`);
  return <InviteAcceptance token={token} email={session.user.email} emailVerified={session.user.emailVerified} />;
}
