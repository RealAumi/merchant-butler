export type ChannelId = "web" | "daxiang";

export interface ChannelAdapter {
  readonly id: ChannelId;
  readonly label: string;
  render(text: string): string;
}

export const webChannel: ChannelAdapter = {
  id: "web",
  label: "网页",
  render: (text) => text,
};

/** Mock 大象. The contract is the same as the web channel; delivery is a prefixed transcript. */
export const daxiangChannel: ChannelAdapter = {
  id: "daxiang",
  label: "大象（模拟）",
  render: (text) => `【大象】${text}`,
};

export const channels: Record<ChannelId, ChannelAdapter> = {
  web: webChannel,
  daxiang: daxiangChannel,
};
