// Re-export the Vercel Fluid Compute http.Server entrypoint from server.ts.
// On Vercel, process.env.VERCEL === "1" initializes a single server instance
// handling both Express routes and ws (/ws/voice) WebSocket upgrades.
export { default } from "./server.js";
