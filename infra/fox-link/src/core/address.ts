/** Who an address belongs to: the first half of an IPv6 address is one customer, the rest changes at will. */
export const networkOf = (full: string) => {
  const address = full.toLowerCase().replace(/^::ffff:(?=\d+\.)/, "");
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.split("::");
  const front = head.split(":").filter(Boolean);
  const back = tail?.split(":").filter(Boolean) ?? [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - front.length - back.length);
  return [...front, ...Array.from({ length: zeros }, () => "0"), ...back]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
};

/** The /48 of an IPv6 network, which one customer can hold with 65,536 networks in it. */
export const siteOf = (network: string) =>
  network.includes(":") ? network.split(":").slice(0, 3).join(":") : network;
