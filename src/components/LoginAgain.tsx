"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { loginAgain } from "../lib/client";

// 로그인이 풀려 생긴 오류면 로그인 화면으로 가는 단추를 보여 준다. 로그인하면 보던 화면으로 돌아온다.
export function LoginAgain({
  error,
  children,
}: {
  readonly error: string;
  readonly children: ReactNode;
}) {
  const path = usePathname();
  return error.endsWith(loginAgain) ? (
    <Link className="button" href={`/login?next=${encodeURIComponent(path)}`}>
      로그인 화면으로
    </Link>
  ) : (
    children
  );
}
