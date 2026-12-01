// Runs the adspower-browser CLI inside this process with the JSON params read from stdin.
// Why: on Windows a command line is limited to 32,767 characters. Cookie imports go past that
// (measured: ~340 chars per cookie once quoted, so ~90 cookies). Params read from stdin never
// touch the command line. The CLI itself is unchanged: we only set process.argv before loading it,
// because it parses process.argv when it loads.
//
// Usage (from runner.js): node cli-launcher.cjs <cliPath> <command> [--port N]   < params on stdin
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  const [cliPath, command, ...rest] = process.argv.slice(2);
  const params = Buffer.concat(chunks).toString('utf8');
  process.argv = [process.argv[0], cliPath, command, ...(params ? [params] : []), ...rest];
  require(cliPath);
});
