import { WelcomeForm } from "../../components/AuthForm";
import { safeNextPath } from "../../lib/next-path";

export const metadata = { title: "약관 동의 · GhostManual" };

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { next } = await searchParams;
  return <WelcomeForm next={safeNextPath(next)} />;
}
