import { createServer } from "node:http";
import "dotenv/config";
import express from "express";
import cors from "cors";
import { isQueuePaused } from "shared";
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

app.get("/healthz", (_req, res) => res.json({ status: "ok" }));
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

initSocketServer(httpServer);
startJobUpdateSubscriber();

const port = process.env.PORT || 3000;
httpServer.listen(port, () => console.log(`Server is running on ${port}`));
