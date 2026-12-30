import { createServer } from "node:http";
import "dotenv/config";
import express from "express";
import cors from "cors";
import { isQueuePaused, prisma, redisClient } from "shared";
import authRoutes from "./routes/authroutes";
import jobRoutes from "./routes/job";
import { initSocketServer } from "./socket";
import { startJobUpdateSubscriber } from "./jobUpdateSubscriber";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const app = express();
const httpServer = createServer(app);
const proxy = process.env.TRUST_PROXY;
if (proxy) app.set("trust proxy", proxy);
app.use(express.json());
app.use(cors({ exposedHeaders: ["X-Has-More"] }));

app.get(["/health", "/healthz"], (_req, res) => res.json({ status: "ok" }));
app.get("/readyz", async (_req, res) => {
  try {
    await isQueuePaused();
    res.json({ status: "ready" });
  } catch {
    res.status(503).json({ status: "unavailable", message: "Database or queue schema unavailable" });
  }
});

app.use("/auth", authRoutes);
app.use("/jobs", jobRoutes);

const io = initSocketServer(httpServer);
const subscriber = startJobUpdateSubscriber();

const port = Number(process.env.PORT || 3000);
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try {
    await io.close();
    subscriber?.disconnect();
    redisClient?.disconnect();
    await prisma.$disconnect();
  } catch (error) {
    console.error("API shutdown failed:", error);
    process.exit(1);
  }
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
httpServer.listen(port, "0.0.0.0", () => console.log(`Server is running on ${port}`));
