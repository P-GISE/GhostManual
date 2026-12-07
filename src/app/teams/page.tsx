import { redirect } from "next/navigation";

export const metadata = { title: "팀 문서함 · GhostManual" };

// 예전 주소. 목록은 내 문서함과 팀 화면의 탭으로 옮겼다.
export default function Page() {
  redirect("/library");
}
