export function isPacketSource(url: string): boolean {
  return /^[^?#]*\.(?:mp4|m4v|mov|webm)(?:[?#]|$)/i.test(url);
}
