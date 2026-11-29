import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Schema } from "effect";

export const ChatRequest = Schema.Struct({
  text: Schema.String,
  requestId: Schema.optional(Schema.String),
});

export const ApprovalRequest = Schema.Struct({
  taskId: Schema.String,
  callId: Schema.String,
  allow: Schema.Boolean,
  payload: Schema.optional(Schema.Unknown),
});

export const TickRequest = Schema.Struct({
  minutes: Schema.Number,
  merchantId: Schema.optional(Schema.String),
});

export const InjectEventRequest = Schema.Struct({
  event: Schema.Literals(["bad_review", "prep_delay", "low_stock", "revenue_drop"]),
  merchantId: Schema.optional(Schema.String),
});

export const ThreadOpenRequest = Schema.Struct({
  id: Schema.String,
});

export const MemoryPatchRequest = Schema.Struct({
  id: Schema.String,
  text: Schema.optional(Schema.String),
});

export const MemoryRequest = Schema.Struct({
  text: Schema.String,
});

export const ScenarioRequest = Schema.Struct({
  scenario: Schema.Literals(["review_wave", "prep_rush", "inventory_crunch", "revenue_drop"]),
});

export const EmployeeIdRequest = Schema.Struct({
  id: Schema.String,
});

export const InstallRequest = Schema.Struct({
  templateId: Schema.String,
  paid: Schema.optional(Schema.Boolean),
  merchantId: Schema.optional(Schema.String),
});

export const ProposeRequest = Schema.Struct({
  action: Schema.String,
  payload: Schema.optional(Schema.Unknown),
});

export const RefreshInsightRequest = Schema.Struct({
  id: Schema.String,
});

export const Health = Schema.Struct({
  ok: Schema.Boolean,
  runtime: Schema.Literals(["node", "celld"]),
  model: Schema.String,
  llm: Schema.String,
});

export const ButlerApi = HttpApi.make("butler").add(
  HttpApiGroup.make("desk").add(
    HttpApiEndpoint.get("health", "/api/health", { success: Health }),
    HttpApiEndpoint.get("merchants", "/api/merchants", { success: Schema.Array(Schema.Unknown) }),
    HttpApiEndpoint.get("dashboard", "/api/merchants/:id", {
      params: { id: Schema.String },
      success: Schema.Unknown,
    }),
    HttpApiEndpoint.post("chat", "/api/merchants/:id/chat", {
      params: { id: Schema.String },
      payload: ChatRequest,
      success: Schema.Struct({ submissionId: Schema.String }),
    }),
    HttpApiEndpoint.post("approval", "/api/merchants/:id/approvals", {
      params: { id: Schema.String },
      payload: ApprovalRequest,
      success: Schema.Struct({ result: Schema.String }),
    }),
    HttpApiEndpoint.post("simulate", "/api/simulate", {
      payload: ScenarioRequest,
      success: Schema.Struct({ ok: Schema.Boolean }),
    }),
  ),
);

export function decode<S extends Schema.Codec<unknown, unknown, never, never>>(
  schema: S,
  value: unknown,
) {
  return Schema.decodeUnknownSync(schema)(value);
}
