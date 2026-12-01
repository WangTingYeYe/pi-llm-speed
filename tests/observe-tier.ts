import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Test probe: expose only the tier, not the request body, headers or raw events.
export default function (pi: ExtensionAPI) {
  pi.on("before_provider_request", ({ payload }, ctx) => {
    const tier = (payload as { service_tier?: string })?.service_tier;
    ctx.ui.notify(`test:outgoing-tier:${tier ?? "omitted"}`, "info");
  });
  pi.on("provider_stream_event", ({ data, provider }, ctx) => {
    if (provider !== "openai-codex") return;
    const event = data as { type?: string; response?: { service_tier?: string } };
    if (["response.completed", "response.done", "response.incomplete"].includes(event?.type ?? "")) {
      ctx.ui.notify(`test:response-tier:${event.response?.service_tier ?? "omitted"}`, "info");
    }
  });
}
