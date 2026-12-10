import { test } from "node:test";
import assert from "node:assert/strict";
import { idYoutube } from "../src/utils/youtube.js";

test("reconhece id e links do YouTube", () => {
  const id = "dQw4w9WgXcQ";
  for (const v of [id, `https://www.youtube.com/watch?v=${id}&t=10`, `https://youtu.be/${id}?si=x`, `youtube.com/embed/${id}`, `https://www.youtube.com/live/${id}`, `https://m.youtube.com/shorts/${id}`]) {
    assert.equal(idYoutube(v), id, v);
  }
});

test("vazio vira null; link de outro site é recusado", () => {
  assert.equal(idYoutube(""), null);
  assert.equal(idYoutube(null), null);
  assert.equal(idYoutube("https://vimeo.com/123"), undefined);
  assert.equal(idYoutube("https://www.youtube.com/watch?v=curto"), undefined);
});
