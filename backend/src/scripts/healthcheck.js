const http = require("http");
const env = require("../config/env");

const url = `http://127.0.0.1:${env.port}/api/health`;

http
  .get(url, (res) => {
    let body = "";
    res.on("data", (chunk) => {
      body += chunk;
    });
    res.on("end", () => {
      console.log(`GET ${url} -> ${res.statusCode}`);
      console.log(body);
      process.exit(res.statusCode === 200 ? 0 : 1);
    });
  })
  .on("error", (error) => {
    console.error(`Health check failed: ${error.message}`);
    process.exit(1);
  });
