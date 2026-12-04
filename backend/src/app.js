const path = require("path");
const fs = require("fs");
const express = require("express");
const cors = require("cors");
const ngoRoutes = require("./routes/ngoRoutes");
const adminRoutes = require("./routes/adminRoutes");
const crisisRoutes = require("./routes/crisisRoutes");
const contactRoutes = require("./routes/contactRoutes");
const { notFound, errorHandler } = require("./middleware/errorHandler");
const env = require("./config/env");

const app = express();
const frontendDir = path.join(__dirname, "../../frontend");

app.disable("x-powered-by");
app.use(cors());
app.use(express.json({ limit: "32kb" }));

/**
 * Serve discover.html with the Maps JS browser API key injected.
 * The HTML file contains the placeholder {{GOOGLE_MAPS_BROWSER_KEY}}
 * which is replaced at request time — the key is never baked into source.
 */
app.get("/pages/discover.html", (_req, res) => {
  const filePath = path.join(frontendDir, "pages", "discover.html");
  try {
    const html = fs.readFileSync(filePath, "utf8").replace(
      "{{GOOGLE_MAPS_BROWSER_KEY}}",
      env.googleMapsBrowserKey
    );
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
  } catch (err) {
    res.status(500).send("Could not load discover page.");
  }
});

app.get("/pages/crisis.html", (_req, res) => {
  const filePath = path.join(frontendDir, "pages", "crisis.html");
  try {
    const html = fs.readFileSync(filePath, "utf8").replace(
      "{{GOOGLE_MAPS_BROWSER_KEY}}",
      env.googleMapsBrowserKey
    );
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
  } catch (err) {
    res.status(500).send("Could not load crisis relief page.");
  }
});

// Static files for all other assets
app.use(express.static(frontendDir));

app.use("/api", ngoRoutes);
app.use("/api", crisisRoutes);
app.use("/api", contactRoutes);
app.use("/api/admin", adminRoutes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
