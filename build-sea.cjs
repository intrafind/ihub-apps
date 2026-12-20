/**
 * Build script for Node.js Single Executable Application (SEA)
 * This uses a simpler approach to avoid postject issues
 *
 * Requires Node.js 26.0.0 or later
 */

const fs = require('node:fs');
const path = require('node:path');
const { execSync, execFileSync } = require('node:child_process');
const os = require('node:os');

// Configuration
const version = require('./package.json').version;
console.log(`Building for version: ${version}`);
const appName = 'ihub-apps';
const outputDir = path.join(__dirname, 'dist-bin');
const defaultConfigDir = path.join(__dirname, 'server', 'defaults');
const clientPublicDir = path.join(__dirname, 'client/dist');
const ihubAppDir = path.join(__dirname, 'packages/ihub-app');
const ihubAppBuilds = ['es', 'umd'];
const browserExtensionDir = path.join(__dirname, 'browser-extension');
const docsDir = path.join(__dirname, 'docs');
const docsReleasesDir = path.join(__dirname, 'docs/releases');
const serverDir = path.join(__dirname, 'server');
const configEnvPath = path.join(__dirname, 'config.env');

// Log system information
console.log(`Node.js version: ${process.version}`);
console.log(`Architecture: ${process.arch}`);
console.log(`Platform: ${process.platform}`);
console.log(`OS: ${os.type()} ${os.release()}`);

// Platform specific details
const platformMap = {
  win32: { suffix: 'win.bat', platform: 'windows' }, // Change to .bat for Windows
  darwin: { suffix: 'macos', platform: 'macos' },
  linux: { suffix: 'linux', platform: 'linux' }
};

// Check for platform override via command line argument
const platformArg = process.argv.find(arg => arg.startsWith('--platform='));
const forcedPlatform = platformArg ? platformArg.split('=')[1] : null;

let currentPlatform;
if (forcedPlatform && platformMap[forcedPlatform]) {
  console.log(`Using forced platform: ${forcedPlatform}`);
  currentPlatform = platformMap[forcedPlatform];
} else {
  currentPlatform = platformMap[os.platform()];
}

if (!currentPlatform) {
  console.error(`Unsupported platform: ${forcedPlatform || os.platform()}`);
  process.exit(1);
}

/**
 * The native ONNX runtime (entity models) ships its libraries for every
 * system and the CUDA provider for Linux, about 600 MB. Keep only this
 * build's system and architecture, without CUDA and TensorRT: a GPU on Linux
 * needs the npm install or an NER service. DirectML (Windows) and CoreML
 * (macOS) are part of the kept files.
 */
function pruneNativeOnnxRuntime(packageDir) {
  const binDir = path.join(packageDir, 'bin');
  if (!fs.existsSync(binDir)) return;
  const keep = `${forcedPlatform || os.platform()}/${process.arch}`;
  for (const napi of fs.readdirSync(binDir)) {
    for (const system of fs.readdirSync(path.join(binDir, napi))) {
      for (const arch of fs.readdirSync(path.join(binDir, napi, system))) {
        const dir = path.join(binDir, napi, system, arch);
        if (`${system}/${arch}` !== keep) {
          fs.rmSync(dir, { recursive: true, force: true });
          continue;
        }
        for (const file of fs.readdirSync(dir)) {
          if (/providers_(cuda|tensorrt)/.test(file))
            fs.rmSync(path.join(dir, file), { force: true });
        }
      }
    }
  }
}

const outputName = `${appName}-v${version}-${currentPlatform.suffix}`;
const outputPath = path.join(outputDir, outputName);

// Ensure output directory exists
if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir, { recursive: true });
}

// Build client first
console.log('Building client...');
try {
  execSync('cd client && npm run build', { stdio: 'inherit' });
  console.log('Client build complete.');
} catch (err) {
  console.error('Error building client:', err);
  process.exit(1);
}

// Build <ihub-app>, which the server provides to other web applications
console.log('Building <ihub-app>...');
try {
  for (const build of ihubAppBuilds) {
    execSync(`npm run build:${build}`, { stdio: 'inherit', cwd: __dirname });
  }
  console.log('<ihub-app> build complete.');
} catch (err) {
  console.error('Error building <ihub-app>:', err);
  process.exit(1);
}

// Create a simplified launcher script
console.log('Creating launcher script...');
const launcherScript = `#!/usr/bin/env node

// Set production environment
process.env.NODE_ENV = 'production';

// Essential dependencies
const path = require('path');
const fs = require('fs');
const { spawn, exec } = require('child_process');
const http = require('http');
const net = require('net');

// Get the directory of this script
const binDir = path.dirname(process.execPath);
console.log(\`Binary directory: \${binDir}\`);

// Set APP_ROOT_DIR environment variable for server.js
process.env.APP_ROOT_DIR = binDir;

// Load config.env using dotenv if available
const configPath = path.join(binDir, 'config.env');
if (fs.existsSync(configPath)) {
  console.log('Found config.env, loading configuration...');
  try {
    // Load dotenv from the bundled node_modules
    const dotenv = require('./server/node_modules/dotenv');
    dotenv.config({ path: configPath });
    console.log('Configuration loaded successfully via dotenv');
  } catch (err) {
    console.error('Error loading config.env with dotenv:', err);
    console.log('Falling back to manual parsing...');
    
    // Fallback to manual parsing if dotenv is not available
    try {
      const configContent = fs.readFileSync(configPath, 'utf8');
      const configLines = configContent.split('\\n');
      
      configLines.forEach(line => {
        if (line.trim().startsWith('#') || !line.trim()) return;
        
        const match = line.match(/^\\s*([\\w.-]+)\\s*=\\s*([^#]*)?\s*(?:#.*)?$/);
        if (match) {
          const key = match[1];
          let value = match[2] || '';
          value = value.trim().replace(/^['"]|['"]$/g, '');
          process.env[key] = value;
        }
      });
      console.log('Configuration loaded successfully via fallback parsing');
    } catch (fallbackErr) {
      console.error('Error with fallback config.env parsing:', fallbackErr);
    }
  }
}

// Check for --update CLI argument before starting the server
const updateArg = process.argv.find(a => a.startsWith('--update'));
if (updateArg) {
  const subcommand = updateArg.includes('=') ? updateArg.split('=')[1] : '';
  const force = process.argv.includes('--force');
  // Dynamic import of the ESM CLI module
  import('./server/cli/update.js').then(mod => {
    mod.runUpdateCLI(subcommand, force, process.argv);
  }).catch(err => {
    console.error('Failed to load update module:', err.message);
    process.exit(1);
  });
} else {

// In-place updates (server/update/swap.cjs). Loaded once, before any update
// is applied: if the updated version is broken, the code that restores the
// previous one is the known-good copy already in memory.
let updateSwap = null;
try {
  updateSwap = require('./server/update/swap.cjs');
} catch (err) {
  console.error('Update support unavailable: ' + err.message);
}
const contentsDirForUpdates = path.resolve(binDir, process.env.CONTENTS_DIR || 'contents');
const logUpdate = message => console.log('[update] ' + message);
// Tells the server that this launcher applies staged updates before it starts
// the server, instead of the server swapping its own files while running.
process.env.IHUB_LAUNCHER_PROTOCOL = String(updateSwap ? updateSwap.LAUNCHER_PROTOCOL : 1);

// Set default values
process.env.HOST = process.env.HOST || '0.0.0.0';
process.env.PORT = process.env.PORT || '3001'; // Changed default to 3001 to avoid common port conflicts

const PORT = parseInt(process.env.PORT, 10);
const HOST = process.env.HOST;

console.log(\`Starting server with NODE_ENV=\${process.env.NODE_ENV}\`);
console.log(\`Server will run with HOST=\${HOST} and PORT=\${PORT}\`);

// Function to check if a port is in use
function isPortInUse(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer()
      .once('error', err => {
        if (err.code === 'EADDRINUSE') {
          console.log(\`Port \${port} is already in use.\`);
          resolve(true);
        } else {
          resolve(false);
        }
      })
      .once('listening', () => {
        server.close();
        resolve(false);
      })
      .listen(port, host);
  });
}

// Function to kill processes using a specific port (macOS only)
async function killProcessOnPort(port) {
  if (process.platform !== 'darwin') return false;
  
  try {
    console.log(\`Attempting to kill process using port \${port}...\`);
    const { exec } = require('child_process');
    
    return new Promise((resolve) => {
      // First, find the process ID using the port
      exec(\`lsof -i :\${port} -t\`, (error, stdout) => {
        if (error) {
          console.log(\`No process found using port \${port}\`);
          resolve(false);
          return;
        }
        
        const pid = stdout.trim();
        if (pid) {
          console.log(\`Found process \${pid} using port \${port}, attempting to terminate it...\`);
          // Kill the process
          exec(\`kill -9 \${pid}\`, (killError) => {
            if (killError) {
              console.error(\`Failed to kill process \${pid}: \${killError.message}\`);
              resolve(false);
            } else {
              console.log(\`Successfully terminated process \${pid}\`);
              resolve(true);
            }
          });
        } else {
          resolve(false);
        }
      });
    });
  } catch (err) {
    console.error(\`Error trying to kill process on port \${port}:\`, err);
    return false;
  }
}

// Create a temporary HTTP server to help free the port
function createTemporaryServer(port, host) {
  return new Promise((resolve) => {
    const tempServer = http.createServer();
    
    // Enable socket reuse options to handle TIME_WAIT state on macOS
    if (process.platform === 'darwin') {
      tempServer.on('listening', () => {
        const serverSocket = tempServer._handle;
        if (serverSocket && typeof serverSocket.setSimultaneousAccepts === 'function') {
          // Set SO_REUSEADDR on the socket to help with TIME_WAIT issues
          serverSocket.setSimultaneousAccepts(true);
        }
      });
    }
    
    tempServer.on('error', (err) => {
      console.log(\`Error creating temporary server: \${err.message}\`);
      resolve(false);
    });
    
    tempServer.listen(port, host, () => {
      console.log(\`Created temporary server on port \${port} to free it up\`);
      tempServer.close(() => {
        console.log(\`Temporary server closed, port \${port} should now be free\`);
        resolve(true);
      });
    });
  });
}

// The running server process, replaced when an update's first start fails
// and the launcher tries again.
let nodeProcess = null;
// Keep track of whether we're in shutdown mode
let shuttingDown = false;
let signalHandlersInstalled = false;

// Start the server
async function startServer() {
  // A shutdown signal can arrive while a retry after a failed update start is pending.
  if (shuttingDown) return;
  try {
    // Apply an update the admin confirmed before restarting: nothing runs from
    // server/ yet, so no file of it is held open (Windows refuses to rename a
    // directory with an open file below it).
    if (updateSwap) {
      try {
        updateSwap.applyPendingUpdate(binDir, { log: logUpdate, contentsDir: contentsDirForUpdates });
      } catch (err) {
        logUpdate('Applying the pending update failed: ' + err.message);
      }
    }

    // Check if port is in use before starting
    const portInUse = await isPortInUse(PORT, HOST);
    
    if (portInUse) {
      console.log(\`Port \${PORT} is already in use. Attempting to resolve...\`);
      
      // Windows-specific port handling
      if (process.platform === 'win32') {
        console.log('On Windows: Please close the application using this port or specify a different port in config.env.');
        console.log('Tip: You can use Task Manager to find and close processes using this port.');
        process.exit(1);
      }
      // macOS-specific port handling
      else if (process.platform === 'darwin') {
        await killProcessOnPort(PORT);
        
        // Wait a moment for the port to be released
        await new Promise(resolve => setTimeout(resolve, 1000));
        
        // Try to "refresh" the port by quickly binding and unbinding
        await createTemporaryServer(PORT, HOST);
        
        // Check again after our best efforts
        const stillInUse = await isPortInUse(PORT, HOST);
        if (stillInUse) {
          console.error(\`Port \${PORT} is still in use after attempting to free it. Please close the application using this port or specify a different port in config.env.\`);
          process.exit(1);
        }
      } 
      // Generic handling for other platforms
      else {
        console.error(\`Port \${PORT} is already in use. Please close the application using this port or specify a different port in config.env.\`);
        process.exit(1);
      }
    }
    
    const serverPath = path.join(binDir, 'server', 'server.js');
    
    if (!fs.existsSync(serverPath)) {
      console.error(\`Error: Server file not found at \${serverPath}\`);
      process.exit(1);
    }
    
    console.log(\`Server path: \${serverPath}\`);
    
    // Start the server as a child process. The node binary is resolved from
    // the installation directory, not process.execPath, so a restart after an
    // update runs the updated Node.js.
    const nodeBinary = path.join(binDir, process.platform === 'win32' ? 'node.exe' : 'node');
    // The telemetry bootstrap runs before the server (see server/instrumentation.mjs).
    const instrumentationPath = path.join(binDir, 'server', 'instrumentation.mjs');
    const serverArgs = fs.existsSync(instrumentationPath)
      ? ['--import', require('url').pathToFileURL(instrumentationPath).href, serverPath]
      : [serverPath];
    nodeProcess = spawn(fs.existsSync(nodeBinary) ? nodeBinary : process.execPath, serverArgs, {
      stdio: 'inherit',
      env: process.env,
      detached: false // Ensure the child process is terminated when parent exits
    });
    
    // Handle server process events. A child that cannot even be spawned (the
    // node binary of an update does not run) emits 'error', possibly followed
    // by 'close'; both end up here, once.
    let serverGone = false;
    const onServerGone = (code) => {
      if (serverGone) return;
      serverGone = true;
      if (shuttingDown) return;
      // An update that has not come up yet: try again, and after repeated
      // failures restore the previous version and start that instead.
      if (updateSwap) {
        let outcome = 'none';
        try {
          outcome = updateSwap.recordServerExit(binDir, code, {
            log: logUpdate,
            contentsDir: contentsDirForUpdates
          });
        } catch (err) {
          logUpdate('Could not record the failed start: ' + err.message);
        }
        if (outcome !== 'none') {
          setTimeout(startServer, 2000);
          return;
        }
      }
      process.exit(code);
    };

    nodeProcess.on('error', (err) => {
      console.error(\`Failed to start server process: \${err}\`);
      onServerGone(1);
    });
    
    nodeProcess.on('close', (code) => {
      console.log(\`Server process exited with code \${code}\`);
      onServerGone(code);
    });
    
    // Platform-specific graceful shutdown handling
    function gracefulShutdown(signal) {
      if (shuttingDown) return;
      shuttingDown = true;
      // Between a failed start and its retry there is no server to stop.
      if (!nodeProcess || nodeProcess.exitCode !== null || nodeProcess.signalCode !== null) {
        process.exit(0);
      }
      
      console.log(\`Received \${signal}. Shutting down server gracefully...\`);
      
      // Set a timeout for forced shutdown
      const forceExitTimer = setTimeout(() => {
        console.log('Forcing exit after timeout...');
        process.exit(1);
      }, 5000); // Force exit after 5 seconds
      
      // Try to kill the child process gracefully
      if (process.platform === 'win32') {
        // On Windows, SIGINT, SIGTERM aren't exactly the same, use appropriate method
        try {
          // On Windows, taskkill is more reliable for terminating processes
          const pid = nodeProcess.pid;
          if (pid) {
            require('child_process').exec(\`taskkill /pid \${pid} /T /F\`);
          } else {
            nodeProcess.kill();
          }
        } catch (err) {
          console.error('Error terminating process:', err);
          nodeProcess.kill();
        }
      } else {
        // Unix platforms can use standard signals
        nodeProcess.kill(signal);
      }
      
      // Register handler for when the process actually exits
      nodeProcess.on('exit', () => {
        clearTimeout(forceExitTimer);
        
        // Create a quick temporary server to ensure the port is released
        if (process.platform === 'darwin') {
          console.log('Running on macOS: Making extra effort to free port before exiting...');
          killProcessOnPort(PORT).then(() => {
            createTemporaryServer(PORT, HOST).then(() => {
              console.log('Server process terminated successfully and port freed.');
              process.exit(0);
            });
          });
        } else {
          console.log('Server process terminated successfully.');
          process.exit(0);
        }
      });
    }
    
    // Set up signal handlers (once: startServer runs again after a failed update start)
    if (!signalHandlersInstalled) {
      signalHandlersInstalled = true;
      process.on('SIGINT', () => gracefulShutdown('SIGINT'));
      process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
      process.on('SIGHUP', () => gracefulShutdown('SIGHUP'));

      // Handle uncaught exceptions
      process.on('uncaughtException', (err) => {
        console.error('Uncaught exception:', err);
        gracefulShutdown('SIGTERM');
      });
    }
    
  } catch (err) {
    console.error('Error starting server:', err);
    process.exit(1);
  }
}

// Start the server
startServer();

} // end of else block (not --update)
`;

// Build our application manually instead of using Node.js SEA
console.log(`Building standalone executable for ${currentPlatform.platform}...`);
try {
  // Create the output directory structure
  console.log('Creating output directory structure...');

  // Recursively copy the server directory excluding node_modules so that any
  // new folders are automatically included. package.json and
  // package-lock.json come along: the dependencies are installed from the
  // lock file below.
  const copyServerFiles = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name === 'node_modules') {
        continue; // skip installed modules
      }

      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        copyServerFiles(srcPath, destPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  };

  copyServerFiles(serverDir, path.join(outputDir, 'server'));
  // The OpenAPI documents of /api/docs, built once here rather than by the
  // server at runtime (see server/utils/apiDocSpecs.js). Fails the build on a
  // malformed @swagger block.
  console.log('Building the API documents...');
  execFileSync(
    process.execPath,
    ['scripts/build-api-docs.js', path.join(outputDir, 'server', 'generated', 'openapi')],
    { cwd: __dirname, stdio: 'inherit' }
  );
  // The server's package.json, stamped with the release version. It keeps its
  // devDependencies and overrides: `npm ci` refuses a package.json that is out
  // of sync with the lock file, and --omit=dev leaves the dev packages out.
  const serverPackageJson = { ...require('./server/package.json'), version, private: true };

  fs.writeFileSync(
    path.join(outputDir, 'server', 'package.json'),
    JSON.stringify(serverPackageJson, null, 2)
  );

  // Install the server dependencies at the versions locked in
  // server/package-lock.json, the ones CI tested. `npm install` would resolve
  // the ranges afresh, so a release would ship whatever was published since
  // and fail once a locked version is younger than min-release-age (.npmrc).
  console.log('Installing server dependencies...');
  execSync('npm ci --omit=dev', {
    cwd: path.join(outputDir, 'server'),
    stdio: 'inherit',
    // The native ONNX runtime never fetches CUDA files: the package drops them.
    env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: 'skip' }
  });
  pruneNativeOnnxRuntime(path.join(outputDir, 'server', 'node_modules', 'onnxruntime-node'));
  // npm's node_modules/.bin holds symlinks (Linux, macOS). The updater refuses
  // archives with links, and the server never runs those executables.
  execSync(`node scripts/update-signing.js strip-bin-links "${path.join(outputDir, 'server')}"`, {
    stdio: 'inherit',
    cwd: __dirname
  });

  // Copy supporting files
  console.log('Copying supporting files...');

  // Copy config.env if it exists
  if (fs.existsSync(configEnvPath)) {
    fs.copyFileSync(configEnvPath, path.join(outputDir, 'config.env'));
  }

  // Copy default configuration (will be used by auto-setup on first run)
  fs.cpSync(defaultConfigDir, path.join(outputDir, 'server', 'defaults'), { recursive: true });

  // Copy shared directory
  const sharedDir = path.join(__dirname, 'shared');
  if (fs.existsSync(sharedDir)) {
    fs.cpSync(sharedDir, path.join(outputDir, 'shared'), { recursive: true });
  }

  // Copy client public files
  fs.cpSync(clientPublicDir, path.join(outputDir, 'public'), { recursive: true });

  // Copy <ihub-app>, served at /packages/ihub-app/{es,umd} (staticRoutes.js)
  for (const build of ihubAppBuilds) {
    fs.cpSync(
      path.join(ihubAppDir, build),
      path.join(outputDir, 'public', 'packages', 'ihub-app', build),
      { recursive: true }
    );
  }

  // Copy browser-extension source files (manifest.json, background.js, icons/).
  // The admin /api/admin/browser-extension/download.{zip,crx} endpoints assemble
  // these alongside the Vite-built extension/ + assets/ chunks under public/.
  if (fs.existsSync(browserExtensionDir)) {
    fs.cpSync(browserExtensionDir, path.join(outputDir, 'browser-extension'), {
      recursive: true,
      filter: src => {
        // Skip developer-only artifacts produced by `npm run extension:build`
        const rel = path.relative(browserExtensionDir, src);
        return !rel.startsWith('extension') && !rel.startsWith('assets');
      }
    });
  }

  // Copy the documentation Markdown and its images (rendered by Admin → Documentation)
  if (fs.existsSync(docsDir)) {
    fs.mkdirSync(path.join(outputDir, 'docs'), { recursive: true });
    for (const name of fs.readdirSync(docsDir)) {
      if (name.toLowerCase().endsWith('.md')) {
        fs.copyFileSync(path.join(docsDir, name), path.join(outputDir, 'docs', name));
      }
    }
    const docsAssetsDir = path.join(docsDir, 'assets');
    if (fs.existsSync(docsAssetsDir)) {
      fs.cpSync(docsAssetsDir, path.join(outputDir, 'docs', 'assets'), { recursive: true });
    }
  }

  // Copy release notes (read by the admin changelog endpoint at runtime)
  if (fs.existsSync(docsReleasesDir)) {
    fs.cpSync(docsReleasesDir, path.join(outputDir, 'docs', 'releases'), { recursive: true });
  }

  // Create a simple launcher shell script on Unix platforms
  if (currentPlatform.platform !== 'windows') {
    const shellLauncher = `#!/bin/bash
# iHub Apps Launcher

# Get the directory where this script is located
DIR="\$(cd "\$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

# Run the server in a loop to support update-triggered restarts.
# Exit code 75 signals that the server needs to restart after an update.
while true; do
  "\${DIR}/node" "\${DIR}/launcher.cjs" "\$@"
  EXIT_CODE=\$?
  if [ "\$EXIT_CODE" -eq 75 ]; then
    echo ""
    echo "Restarting after update..."
    echo ""
    # Find the launcher script — version in the filename may have changed after update
    for f in "\${DIR}"/ihub-apps-v*; do
      case "\$f" in *.bat) continue ;; esac
      if [ -x "\$f" ]; then
        exec "\$f" "\$@"
      fi
    done
    # Fallback: continue the loop (runs node + launcher.cjs directly)
    continue
  else
    exit \$EXIT_CODE
  fi
done
`;

    fs.writeFileSync(path.join(outputDir, outputName), shellLauncher);
    fs.chmodSync(path.join(outputDir, outputName), 0o755);
  } else {
    // On Windows, create a more robust batch file
    const batchLauncher = `@echo off
REM iHub Apps Launcher

REM Get the directory where this batch file is located (handles spaces in paths)
set "DIR=%~dp0"

REM Check if node.exe exists
if not exist "%DIR%node.exe" (
  echo Error: node.exe not found in the application directory.
  echo Please ensure the application was properly extracted.
  pause
  exit /b 1
)

REM Run the server in a loop to support update-triggered restarts.
REM Exit code 75 signals that the server needs to restart after an update.
:loop
"%DIR%node.exe" "%DIR%launcher.cjs" %*
set EXIT_CODE=%ERRORLEVEL%
if %EXIT_CODE% equ 75 (
  echo.
  echo Restarting after update...
  echo.
  goto loop
)
if %EXIT_CODE% neq 0 (
  echo Application exited with error code %EXIT_CODE%
  pause
)
exit /b %EXIT_CODE%
`;

    fs.writeFileSync(path.join(outputDir, outputName), batchLauncher);

    // Windows service files: WinSW XML config + install/uninstall helper scripts.
    // WinSW (https://github.com/winsw/winsw) is downloaded at BUILD time via curl
    // and bundled in the zip — no internet access is required on the target server.
    const winswXml = String.raw`<?xml version="1.0" encoding="UTF-8"?>
<service>
  <id>ihub-apps</id>
  <name>iHub Apps</name>
  <description>iHub Apps AI Platform - serves AI-powered applications on port 3000</description>
  <executable>%BASE%\node.exe</executable>
  <arguments>"%BASE%\launcher.cjs"</arguments>
  <logpath>%BASE%\logs</logpath>
  <log mode="roll-by-size">
    <sizeThreshold>10240</sizeThreshold>
    <keepFiles>8</keepFiles>
  </log>
  <onfailure action="restart" delay="10 sec"/>
  <onfailure action="restart" delay="30 sec"/>
  <onfailure action="restart" delay="1 min"/>
  <resetfailure>1 hour</resetfailure>
  <startmode>Automatic</startmode>
</service>
`;

    const installServiceCmd = `@echo off
REM iHub Apps - Windows Service Installer
REM Run this script as Administrator to install iHub Apps as a Windows service.
REM The service will start automatically with Windows and restart on failure.

net session >nul 2>&1
if %ERRORLEVEL% neq 0 goto NEED_ADMIN

set "DIR=%~dp0"
set "SERVICE_EXE=%DIR%ihub-apps-service.exe"

echo.
echo  iHub Apps - Windows Service Installer
echo  =========================================
echo.

if not exist "%SERVICE_EXE%" (
    echo  Error: ihub-apps-service.exe not found in %DIR%
    echo  This file is bundled in the distribution package.
    echo  Please re-download the iHub Apps Windows package from the releases page.
    pause
    exit /b 1
)

echo  Installing iHub Apps as a Windows service...
"%SERVICE_EXE%" install
if %ERRORLEVEL% neq 0 goto INSTALL_FAILED

echo.
echo  =========================================
echo   Service installed successfully!
echo  =========================================
echo.
echo  Service name  : iHub Apps
echo  Auto-start    : Yes (starts automatically with Windows)
echo  Log files     : %DIR%logs
echo.
echo  To start the service now, run in an elevated Command Prompt:
echo    sc start "iHub Apps"
echo.
echo  Or open Services (services.msc) and start "iHub Apps" manually.
echo.
pause
exit /b 0

:NEED_ADMIN
echo.
echo  Error: Administrator privileges required.
echo  Right-click install-service.cmd and select "Run as administrator"
echo.
pause
exit /b 1

:INSTALL_FAILED
echo.
echo  Error: Failed to install the service.
echo  If "iHub Apps" is already installed, run uninstall-service.cmd first.
echo.
pause
exit /b 1
`;

    const uninstallServiceCmd = `@echo off
REM iHub Apps - Windows Service Uninstaller
REM Run this script as Administrator to remove the iHub Apps Windows service.

net session >nul 2>&1
if %ERRORLEVEL% neq 0 goto NEED_ADMIN

set "DIR=%~dp0"
set "SERVICE_EXE=%DIR%ihub-apps-service.exe"

echo.
echo  iHub Apps - Windows Service Uninstaller
echo  ===========================================
echo.

if not exist "%SERVICE_EXE%" goto FALLBACK_SC

echo  Stopping iHub Apps service...
"%SERVICE_EXE%" stop >nul 2>&1

echo  Removing iHub Apps service...
"%SERVICE_EXE%" uninstall
if %ERRORLEVEL% neq 0 goto FALLBACK_SC

echo.
echo  Service removed successfully.
echo.
pause
exit /b 0

:FALLBACK_SC
echo  Using sc.exe to remove service...
sc stop "ihub-apps" >nul 2>&1
sc delete "ihub-apps"
if %ERRORLEVEL% equ 0 (
    echo  Service removed successfully.
) else (
    echo  Service not found or already removed.
)
echo.
pause
exit /b 0

:NEED_ADMIN
echo.
echo  Error: Administrator privileges required.
echo  Right-click uninstall-service.cmd and select "Run as administrator"
echo.
pause
exit /b 1
`;

    fs.writeFileSync(path.join(outputDir, 'ihub-apps-service.xml'), winswXml);
    fs.writeFileSync(path.join(outputDir, 'install-service.cmd'), installServiceCmd);
    fs.writeFileSync(path.join(outputDir, 'uninstall-service.cmd'), uninstallServiceCmd);
    console.log(
      'Created Windows service files (ihub-apps-service.xml, install-service.cmd, uninstall-service.cmd).'
    );

    // Download WinSW at build time so it ships inside the zip.
    // curl is available on Linux, macOS, and Windows 10+ (1803+).
    const winswDest = path.join(outputDir, 'ihub-apps-service.exe');
    const winswUrl = 'https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe';
    if (fs.existsSync(winswDest)) {
      console.log('WinSW already present, skipping download.');
    } else {
      console.log(`Downloading WinSW from ${winswUrl} ...`);
      try {
        execSync(`curl -L -f -o "${winswDest}" "${winswUrl}"`, { stdio: 'inherit' });
        console.log('WinSW downloaded and bundled as ihub-apps-service.exe');
      } catch (err) {
        console.error('Error: Failed to download WinSW service wrapper.');
        console.error(`URL: ${winswUrl}`);
        console.error(`Target: ${winswDest}`);
        console.error(
          'Download it manually and place it as ihub-apps-service.exe in dist-bin/ to complete the build.'
        );
        process.exit(1);
      }
    }
  }

  // Write the launcher script
  fs.writeFileSync(path.join(outputDir, 'launcher.cjs'), launcherScript);

  // Create version file for binary
  fs.writeFileSync(path.join(outputDir, 'version.txt'), version);
  console.log(`Created version file: ${version}`);

  // Copy Node.js binary with platform-specific name
  console.log('Copying Node.js executable...');
  if (currentPlatform.platform === 'windows') {
    // For Windows, copy as node.exe and don't try to set Unix permissions
    fs.copyFileSync(process.execPath, path.join(outputDir, 'node.exe'));
  } else {
    // For Unix platforms (macOS and Linux)
    fs.copyFileSync(process.execPath, path.join(outputDir, 'node'));
    fs.chmodSync(path.join(outputDir, 'node'), 0o755);
  }

  // The manifest the updater verifies every file of an update against (and
  // whose signature it checks). The release workflow rewrites and signs it
  // right before packing, after the last file has been added to dist-bin.
  console.log('Writing update manifest...');
  execSync(
    `node scripts/update-signing.js manifest "${outputDir}" --platform=${currentPlatform.platform} --arch=${process.arch}`,
    { stdio: 'inherit', cwd: __dirname }
  );

  console.log('Standalone application build completed successfully.');
} catch (err) {
  console.error('Error building standalone application:', err);
  console.error(err.stack);
  process.exit(1);
}

// Success message
console.log(`
Build completed successfully!
  
Executable: ${outputPath}
  
To run the application:
1. Navigate to the dist-bin directory: cd ${outputDir}
2. Run the executable: ./${outputName}
`);

console.log('Done!');
