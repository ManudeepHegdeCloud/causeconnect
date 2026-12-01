function timestamp() {
  return new Date().toISOString();
}

function createLogger(scope) {
  const prefix = `[${scope}]`;
  return {
    info(message) {
      console.log(`${timestamp()} ${prefix} ${message}`);
    },
    warn(message) {
      console.warn(`${timestamp()} ${prefix} ${message}`);
    },
    error(message, error) {
      if (error) {
        console.error(`${timestamp()} ${prefix} ${message}`, error);
        return;
      }
      console.error(`${timestamp()} ${prefix} ${message}`);
    },
  };
}

module.exports = { createLogger };
