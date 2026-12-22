import test from "node:test";
import assert from "node:assert/strict";
import { knowledgeModels } from "../knowledge-models.mjs";
const cfg = {
  chatProvider: "p",
  chatModel: "model",
  draftMaxTokens: 5000,
  draftRetryMaxTokens: 10000,
};
const valid = JSON.stringify({ content: "操作正文", quotes: ["原文"] });
async function withResponses(responses, run, extra = {}) {
  const original = globalThis.fetch,
    calls = [];
  globalThis.fetch = async (_url, input) => {
    if (extra.authMode === "none") assert.equal(input.headers.authorization, undefined);
    else assert.equal(input.headers.authorization, "Bearer test");
    calls.push(JSON.parse(input.body));
    const data = responses.shift();
    assert(data, "unexpected extra request");
    return { ok: true, json: async () => data };
  };
  try {
    const models = knowledgeModels(async () => ({
      enabled: true,
      apiKey: "test",
      config: {
        api: "openai-completions",
        authMode: extra.authMode,
        baseURL: "http://test.invalid/v1",
        compat: extra.compat || {},
        models: [{ id: "model", ...extra.model }],
      },
    }));
    await run(models, calls);
  } finally {
    globalThis.fetch = original;
  }
}
const response = (content, reason = "stop", other = {}) => ({
  choices: [{ finish_reason: reason, message: { content, ...other } }],
  usage: {
    completion_tokens: 4500,
    completion_tokens_details: { reasoning_tokens: 2000 },
  },
});
test("XLSX Wiki accepts a draft without model-generated citations", async () => {
  await withResponses(
    [response(JSON.stringify({ content: "检查结果：正常" }))],
    async (models, calls) => {
      const draft = await models.draft(cfg, "A1: 正常", { spreadsheet: true });
      assert.equal(draft.content, "检查结果：正常");
      assert.match(calls[0].messages[0].content, /保留表首字段与合并组/);
      assert.doesNotMatch(calls[0].messages[0].content, /quoteIds|quotes（/);
    },
  );
});
test("Wiki handles whitespace and JSON fences without retrying or reading reasoning text", async () => {
  await withResponses(
    [response(" \n```json\n" + valid + "\n```  ")],
    async (m, calls) => {
      const r = await m.draft(cfg, "原文");
      assert.equal(r.content, "操作正文");
      assert.equal(calls.length, 1);
      assert.equal(r._diagnostics.attempts[0].finishReason, "stop");
    },
  );
  await withResponses([response([{ type: "text", text: valid }])], async (m) =>
    assert.equal((await m.draft(cfg, "原文")).content, "操作正文"),
  );
});
test("length-truncated Wiki retries once with a larger bounded budget and concise JSON request", async () => {
  await withResponses(
    [
      response('{"content":"incomplete', "length", {
        reasoning_content: "private reasoning",
      }),
      response(valid),
    ],
    async (m, calls) => {
      const r = await m.draft(cfg, "原文");
      assert.equal(calls.length, 2);
      assert.equal(calls[0].max_tokens, 5000);
      assert.equal(calls[1].max_tokens, 10000);
      assert.equal(r._diagnostics.attempts[0].problem, "truncated");
      assert(!JSON.stringify(r._diagnostics).includes("private reasoning"));
    },
  );
});
test("malformed JSON retry respects registered output limit and alternate token field", async () => {
  await withResponses(
    [response("invalid"), response("still invalid")],
    async (m, calls) => {
      await assert.rejects(m.draft(cfg, "sensitive source"), (error) => {
        assert.match(error.message, /JSON 格式不正确/);
        assert.equal(error.diagnostics.attempts.length, 2);
        assert(!JSON.stringify(error.diagnostics).includes("sensitive source"));
        return true;
      });
      assert.equal(calls[0].max_completion_tokens, 5000);
      assert.equal(calls[1].max_completion_tokens, 6000);
      assert(!Object.hasOwn(calls[1], "max_tokens"));
    },
    {
      model: { maxTokens: 6000 },
      compat: { maxTokensField: "max_completion_tokens" },
    },
  );
});
test("reasoning-only responses stay failures; refusals are never retried as formatting errors", async () => {
  await withResponses(
    [
      response(null, "stop", { reasoning_content: valid }),
      response(null, "stop", { reasoning_content: valid }),
    ],
    async (m) => assert.rejects(m.draft(cfg, "原文"), /只返回了推理过程/),
  );
  await withResponses(
    [response(null, "content_filter", { refusal: "blocked" })],
    async (m, calls) => {
      await assert.rejects(m.draft(cfg, "原文"), /未提供可用正文/);
      assert.equal(calls.length, 1);
    },
  );
});

test("production budgets are configurable beyond the former hardcoded cap and honor model ceilings", async () => {
  await withResponses(
    [response("partial", "length"), response(valid)],
    async (m, calls) => {
      await m.draft(
        { ...cfg, draftMaxTokens: 12000, draftRetryMaxTokens: 24000 },
        "原文",
      );
      assert.equal(calls[0].max_tokens, 12000);
      assert.equal(calls[1].max_tokens, 18000);
    },
    { model: { maxTokens: 18000 } },
  );
  await withResponses([response(valid)], async (m, calls) => {
    await m.draft({ chatProvider: "p", chatModel: "model" }, "原文");
    assert.equal(calls[0].max_tokens, 16000);
  });
});
test("production HTTP errors explain a recovery path without exposing response bodies", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 429,
    json: async () => ({ secret: "must not be exposed" }),
  });
  try {
    const models = knowledgeModels(async () => ({
      enabled: true,
      config: {
        api: "openai-completions",
        baseURL: "http://test.invalid",
        models: [{ id: "model" }],
      },
    }));
    await assert.rejects(models.draft(cfg, "原文"), (error) => {
      assert.match(error.message, /429/);
      assert.match(error.message, /限流或额度/);
      assert(!error.message.includes("must not"));
      return true;
    });
  } finally {
    globalThis.fetch = original;
  }
});

test("enterprise models without credentials omit authorization during Wiki generation", async () => {
  await withResponses(
    [response(valid)],
    async (models) => {
      const result = await models.draft(cfg, "原文");
      assert.ok(result);
    },
    { authMode: "none" },
  );
});

test('direct light-app calls report provider usage once and keep missing counts unknown',async()=>{
  const records=[]
  const target={providerId:'p',model:'model',instruction:'private instruction'}
  const response={choices:[{message:{content:'private output'}}]}
  const usage={prompt_tokens:32,completion_tokens:4,prompt_tokens_details:{cached_tokens:12}}
  await withResponses([{...response,usage},response,{usage}], async models=>{
    const call=()=>models.lightApp(target,{text:'private input'},e=>records.push(e))
    await call()
    await call()
    await assert.rejects(call(),/模型返回无效/)
  })
  assert.equal(records.length,3)
  assert.equal(records[0].totalTokens,36)
  assert.equal(records[0].cacheReadTokens,12)
  assert.equal(records[1].quality,'unknown')
  assert.equal(records[2].result,'error')
  assert.equal(records[2].inputTokens,32)
  assert.doesNotMatch(JSON.stringify(records),/private/)
})

test('knowledge counts each provider request including retries and embeddings without leaking content', async () => {
  const calls=[]
  const metered={...cfg,embeddingProvider:'p',embeddingModel:'model',recordUsage:e=>calls.push(e)}
  await withResponses([
    {...response('truncated','length'),usage:{total_tokens:24}},
    {...response(valid),usage:{total_tokens:30}},
    {data:[{embedding:[1,2]}],usage:{prompt_tokens:5,total_tokens:5}},
  ],async models=>{
    await models.draft(metered,'private input')
    await models.embed(metered,'private document')
  })
  assert.deepEqual(calls.map(e=>e.totalTokens),[24,30,5])
  assert.doesNotMatch(JSON.stringify(calls),/private|操作正文/)
})
