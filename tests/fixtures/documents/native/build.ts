import { strToU8, zipSync } from "fflate";
export const enc = (text: string) => new TextEncoder().encode(text);
export const pack = (parts: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)])), { level: 6 });
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export function docx(body = "<w:p><w:r><w:t>한글</w:t></w:r></w:p>") {
  return {
    "[Content_Types].xml":
      '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": `<Relationships><Relationship Id="r1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `<w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`,
  };
}
export const wp = (s: string) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`;
export function hwpx(first = "첫째", second = "둘째") {
  return {
    mimetype: "application/hwp+zip",
    "Contents/content.hpf":
      '<opf:package xmlns:opf="opf"><opf:manifest><opf:item id="s1" href="section1.xml" media-type="application/xml"/><opf:item id="s0" href="section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="s1"/><opf:itemref idref="s0"/></opf:spine></opf:package>',
    "Contents/section0.xml": `<hs:sec xmlns:hs="hs" xmlns:hp="hp"><hp:p><hp:run><hp:t>${second}</hp:t></hp:run></hp:p></hs:sec>`,
    "Contents/section1.xml": `<hs:sec xmlns:hs="hs" xmlns:hp="hp"><hp:p><hp:run><hp:t>${first}</hp:t></hp:run></hp:p></hs:sec>`,
  };
}
export function pptx(first = "첫 슬라이드", second = "두 슬라이드") {
  return {
    "[Content_Types].xml":
      '<Types><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
    "_rels/.rels": `<Relationships><Relationship Id="r1" Type="${rel}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    "ppt/presentation.xml":
      '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="2" r:id="r2"/><p:sldId id="1" r:id="r1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Type="${rel}/slide" Target="slides/slide1.xml"/><Relationship Id="r2" Type="${rel}/slide" Target="slides/slide2.xml"/></Relationships>`,
    "ppt/slides/slide1.xml": `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${second}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    "ppt/slides/slide2.xml": `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${first}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  };
}

export function largeNative(format: "hwpx" | "pptx", count: number) {
  const parts: Record<string, string> = {};
  const expectedBlocks: {
    kind: "paragraph" | "slide" | "table-row";
    path: string;
    text: string;
    cells?: string[];
  }[] = [];
  const sections = Math.ceil(count / 100);
  const ids = Array.from({ length: sections }, (_, index) => index + 1);
  if (format === "hwpx") {
    parts["mimetype"] = "application/hwp+zip";
    parts["Contents/content.hpf"] =
      '<opf:package xmlns:opf="opf"><opf:manifest>' +
      [...ids]
        .reverse()
        .map((id) => `<opf:item id="s${id}" href="section${id}.xml" media-type="application/xml"/>`)
        .join("") +
      "</opf:manifest><opf:spine>" +
      ids.map((id) => `<opf:itemref idref="s${id}"/>`).join("") +
      "</opf:spine></opf:package>";
  } else {
    const initial = pptx();
    parts["[Content_Types].xml"] = initial["[Content_Types].xml"];
    parts["_rels/.rels"] = initial["_rels/.rels"];
    parts["ppt/presentation.xml"] =
      '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>' +
      ids.map((id) => `<p:sldId id="${id}" r:id="r${id}"/>`).join("") +
      "</p:sldIdLst></p:presentation>";
    parts["ppt/_rels/presentation.xml.rels"] =
      "<Relationships>" +
      [...ids]
        .reverse()
        .map(
          (id) => `<Relationship Id="r${id}" Type="${rel}/slide" Target="slides/slide${id}.xml"/>`,
        )
        .join("") +
      "</Relationships>";
  }
  for (const id of ids) {
    const fragments: string[] = [];
    for (let local = 1; local <= 100; local++) {
      const index = (id - 1) * 100 + local;
      if (index > count) break;
      const number = String(index).padStart(5, "0");
      const text = `${format === "hwpx" ? "첫째" : "첫 슬라이드"} 한글 항목 ${number}`;
      const cells = index % 10 === 0 ? [`구분 ${number}`, `내용 ${number}`] : undefined;
      expectedBlocks.push({
        kind: cells ? "table-row" : format === "hwpx" ? "paragraph" : "slide",
        path: `${format === "hwpx" ? "section" : "slide"}/${id}/block/${local}`,
        text: cells ? cells.join("\t") : text,
        ...(cells ? { cells } : {}),
      });
      if (format === "hwpx") {
        fragments.push(
          cells
            ? "<hp:tbl><hp:tr>" +
                cells
                  .map(
                    (cell) => `<hp:tc><hp:p><hp:run><hp:t>${cell}</hp:t></hp:run></hp:p></hp:tc>`,
                  )
                  .join("") +
                "</hp:tr></hp:tbl>"
            : `<hp:p><hp:run><hp:t>${text}</hp:t></hp:run></hp:p>`,
        );
      } else {
        fragments.push(
          cells
            ? "<p:graphicFrame><a:tbl><a:tr>" +
                cells
                  .map(
                    (cell) =>
                      `<a:tc><a:txBody><a:p><a:r><a:t>${cell}</a:t></a:r></a:p></a:txBody></a:tc>`,
                  )
                  .join("") +
                "</a:tr></a:tbl></p:graphicFrame>"
            : `<p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`,
        );
      }
    }
    if (format === "hwpx") {
      parts[`Contents/section${id}.xml`] =
        `<hs:sec xmlns:hs="hs" xmlns:hp="hp">${fragments.join("")}</hs:sec>`;
    } else {
      parts[`ppt/slides/slide${id}.xml`] =
        `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${fragments.join("")}</p:spTree></p:cSld></p:sld>`;
    }
  }
  return { parts, expectedBlocks };
}
