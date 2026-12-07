import { ManualDetail } from "../../../components/ManualDetail";

export const metadata = { title: "매뉴얼 · GhostManual" };
export default async function Page({ params }: { readonly params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ManualDetail id={id} />;
}
