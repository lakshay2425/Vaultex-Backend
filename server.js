import { config } from "./src/config/config.js";
import { initializeApp } from "./app.js";

const startServer = async () => {
    try {
        const app = await initializeApp();
        const PORT = config.get("PORT");
        app.listen(PORT, () => {
            console.log(`Server is running on port ${PORT}`);
        });
    } catch (error) {
        console.error("Failed to start server:", error.message);
        process.exit(1);
    }
};

startServer();
