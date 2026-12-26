import { Redis } from "ioredis";

const redisUrl = process.env.REDIS_URL;
const redisClient = redisUrl
  ? new Redis(redisUrl, { enableOfflineQueue: false, commandTimeout: 2000 })
  : null;

redisClient?.on("error", (error) => console.error("Redis publisher error:", error));

export default redisClient;
