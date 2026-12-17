import assert from "node:assert/strict";
import { describe, it } from "node:test";

function isWorkFilePdf(url) {
  try {
    const u = new URL(url, "https://manageonline.alldata.com/");
    if (!/\/WorkFile\.ashx$/i.test(u.pathname) && !/WorkFile\.ashx$/i.test(u.pathname)) return false;
    const name = String(u.searchParams.get("name") || "").toUpperCase();
    return name.endsWith(".PDF");
  } catch {
    return false;
  }
}

describe("WorkFile.ashx PDF detect", () => {
  it("matches PTEMP.PDF on WorkFile.ashx", () => {
    assert.equal(
      isWorkFilePdf("https://manageonline.alldata.com/Alldata/WorkFile.ashx?name=PTEMP.PDF&rnd=abc"),
      true,
    );
  });

  it("rejects non-PDF WorkFile names", () => {
    assert.equal(
      isWorkFilePdf("https://manageonline.alldata.com/Alldata/WorkFile.ashx?name=PTEMP.TXT&rnd=abc"),
      false,
    );
  });

  it("rejects unrelated AllData URLs", () => {
    assert.equal(isWorkFilePdf("https://manageonline.alldata.com/Alldata/ReportViewer.aspx"), false);
  });
});
