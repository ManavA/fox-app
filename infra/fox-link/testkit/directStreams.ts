import type { ByteStream } from "@t3tools/shared/foxLink/client";

/** Two ends of a connection that needs no relay. */
export const socketPair = (): [ByteStream, ByteStream] => {
  const [there, back] = [
    new TransformStream<Uint8Array, Uint8Array>(),
    new TransformStream<Uint8Array, Uint8Array>(),
  ];
  const close = () => {
    void there.writable.abort().catch(() => undefined);
    void back.writable.abort().catch(() => undefined);
  };
  return [
    { readable: back.readable, writable: there.writable, close },
    { readable: there.readable, writable: back.writable, close },
  ];
};
