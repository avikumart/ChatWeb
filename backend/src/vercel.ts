import { createChatWebServer } from "./server.js";

const instance = createChatWebServer();

// Export the http.Server so Express routes and ws (/ws/voice) upgrades
// run natively on Vercel Functions (Fluid Compute).
export default instance.server;
