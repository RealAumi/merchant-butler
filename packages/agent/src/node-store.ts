import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { openMerchant, type MerchantHandle, type OpenMerchantOptions } from "./session.ts";

export async function openMerchantFile(
  file: string,
  options: Omit<OpenMerchantOptions, "storage">,
): Promise<MerchantHandle> {
  const storage = await openNodeSqliteStorage(file);
  return openMerchant({ ...options, storage });
}
