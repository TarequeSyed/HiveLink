import { MemoryStore } from "@hivelink/server";
import { storeContract } from "./store-contract.js";

storeContract("memory", () => new MemoryStore());
