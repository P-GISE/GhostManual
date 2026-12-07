import { TeamPage } from "../../../components/TeamPage";

export const metadata = { title: "팀 문서함 · GhostManual" };
export default async function Page({ params }: { readonly params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TeamPage id={id} />;
}
