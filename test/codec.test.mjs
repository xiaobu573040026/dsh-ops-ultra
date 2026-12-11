// ultra_codec 的单元测试：编解码往返、非法输入拒绝、uuid 语义、边界。
import { test } from "node:test";
import assert from "node:assert/strict";
import { codec } from "../lib/tools/codec.js";

test("codec: base64 往返（含中文与 emoji）", () => {
  const text = "你好，世界 🌍";
  const enc = codec({ action: "encode", format: "base64", input: text });
  assert.equal(enc.ok, true);
  assert.equal(enc.result, Buffer.from(text, "utf8").toString("base64"));
  const dec = codec({ action: "decode", format: "base64", input: enc.result });
  assert.equal(dec.ok, true);
  assert.equal(dec.result, text);
  assert.equal(dec.lossless, true);
});

test("codec: base64url 用 - _ 而不是 + /", () => {
  const enc = codec({ action: "encode", format: "base64url", input: "a+b/c?" });
  assert.equal(enc.ok, true);
  assert.doesNotMatch(enc.result, /[+/]/);
  assert.match(enc.result, /[-_]/);
  const dec = codec({ action: "decode", format: "base64url", input: enc.result });
  assert.equal(dec.result, "a+b/c?");
});

test("codec: base64 非 4 倍数与非法字符被拒绝（不静默丢字符）", () => {
  assert.equal(codec({ action: "decode", format: "base64", input: "abcde" }).ok, false);
  assert.match(codec({ action: "decode", format: "base64", input: "abcde" }).error, /4 的倍数/);
  assert.equal(codec({ action: "decode", format: "base64", input: "@@@@" }).ok, false);
});

test("codec: url 编码往返，非法百分号序列报错", () => {
  const enc = codec({ action: "encode", format: "url", input: "a b&c=中" });
  assert.equal(enc.result, "a%20b%26c%3D%E4%B8%AD");
  const dec = codec({ action: "decode", format: "url", input: enc.result });
  assert.equal(dec.result, "a b&c=中");
  const bad = codec({ action: "decode", format: "url", input: "%E4%B8" });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /不完整/);
});

test("codec: hex 往返，奇数长度与非法字符被拒绝", () => {
  const enc = codec({ action: "encode", format: "hex", input: "hi" });
  assert.equal(enc.result, "6869");
  assert.equal(codec({ action: "decode", format: "hex", input: enc.result }).result, "hi");
  assert.equal(codec({ action: "decode", format: "hex", input: "686" }).ok, false);
  assert.equal(codec({ action: "decode", format: "hex", input: "zz" }).ok, false);
});

test("codec: uuid 只生成，不接受 input 也不能 decode", () => {
  const gen = codec({ action: "encode", format: "uuid" });
  assert.equal(gen.ok, true);
  assert.match(gen.result, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(codec({ action: "encode", format: "uuid", input: "x" }).ok, false);
  assert.equal(codec({ action: "decode", format: "uuid", input: gen.result }).ok, false);
});

test("codec: 未知 format / action 被拒绝", () => {
  assert.equal(codec({ action: "encode", format: "nope", input: "x" }).ok, false);
  assert.equal(codec({ action: "nope", format: "base64", input: "x" }).ok, false);
});

test("codec: 空输入 encode 报错，空 base64 解码返回空串", () => {
  assert.equal(codec({ action: "encode", format: "base64", input: "" }).ok, false);
  assert.deepEqual(codec({ action: "decode", format: "base64", input: "" }), {
    ok: true,
    format: "base64",
    result: "",
    bytes: 0,
  });
});
