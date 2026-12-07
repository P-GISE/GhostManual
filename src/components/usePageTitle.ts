import { useEffect } from "react";

// 자료 이름을 알게 되면 브라우저 탭 제목 앞에 붙여 탭끼리 구분되게 한다.
export function usePageTitle(name: string | null | undefined) {
  useEffect(() => {
    if (name) document.title = `${name} · GhostManual`;
  }, [name]);
}
