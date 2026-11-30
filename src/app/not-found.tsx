import Link from "next/link";

export default function NotFound() {
  return (
    <div className="prose">
      <span className="eyebrow">404</span>
      <h1>찾는 화면이 없습니다</h1>
      <p className="muted">
        주소가 바뀌었거나 지워진 화면입니다. 업무나 매뉴얼이 삭제됐거나 볼 권한이 없을 때도 이
        화면이 나옵니다.
      </p>
      <div className="actions">
        <Link className="button" href="/library">
          내 문서함으로
        </Link>
        <Link className="button secondary" href="/">
          첫 화면으로
        </Link>
      </div>
    </div>
  );
}
