import { ManualEditor } from "../../../../components/ManualEditor";

export const metadata = { title: "매뉴얼 수정 · GhostManual" };
export default async function Page({ params }: { readonly params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ManualEditor id={id} />;
}
