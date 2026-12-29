param(
  [ValidateSet("config", "build", "up", "observability", "down", "ps", "logs", "restart")]
  [string]$Action = "up"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$compose = Join-Path $root "infrastructure\docker\docker-compose.yml"
$envFile = Join-Path $root ".env"

if (-not (Test-Path $envFile)) {
  throw "Missing root .env file. Copy .env.example to .env and set POSTGRES_PASSWORD, RABBITMQ_PASSWORD, ADMIN_API_KEY, and API_KEY_PEPPER."
}

$composeArgs = @(
  "compose",
  "--env-file",
  $envFile,
  "-f",
  $compose
)

switch ($Action) {
  "config" { & docker @($composeArgs + @("config", "--quiet")) }
  "build" { & docker @($composeArgs + @("build")) }
  "up" { & docker @($composeArgs + @("up", "-d", "--build")) }
  "observability" { & docker @($composeArgs + @("--profile", "observability", "up", "-d", "--build")) }
  "down" { & docker @($composeArgs + @("down")) }
  "ps" { & docker @($composeArgs + @("ps")) }
  "logs" { & docker @($composeArgs + @("logs", "--tail=100")) }
  "restart" {
    & docker @($composeArgs + @("down"))
    & docker @($composeArgs + @("up", "-d"))
  }
}

if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
