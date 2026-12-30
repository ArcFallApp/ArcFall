// A YouTube channel link (the address-bar pill and the card menu offer "Follow channel" for these):
// /@name, /channel/UC…, /c/name, /user/name, then at most one of the channel's video tabs.
const CHANNEL = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:@[^/?#\s]+|channel\/UC[\w-]+|c\/[^/?#\s]+|user\/[^/?#\s]+)(?:\/(?:videos|shorts|streams|featured))?\/?(?:[?#]\S*)?$/i;

export function channelUrl(url: string): boolean {
  return CHANNEL.test(url.trim());
}
