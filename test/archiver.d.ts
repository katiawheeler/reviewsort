declare module "archiver" {
  import { Writable } from "node:stream";

  interface Archiver extends Writable {
    append(source: string | Buffer, data: { name: string }): this;
    finalize(): void;
  }

  function archiver(format: "zip", options?: { zlib?: { level?: number } }): Archiver;
  export default archiver;
}
