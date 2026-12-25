<#
.SYNOPSIS
    Flintway Web 一键打包前端并启动 Go 服务。
.EXAMPLE
    .\start.ps1
    .\start.ps1 -SkipBuild
#>
param(
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$WebRoot = $PSScriptRoot
$FrontendDir = Join-Path $WebRoot "frontend"

if (-not $SkipBuild) {
    Write-Host "[1/2] 正在打包前端 (frontend)..." -ForegroundColor Cyan
    Push-Location $FrontendDir
    try {
        if (-not (Test-Path "node_modules")) {
            Write-Host "未检测到 node_modules，正在安装依赖..." -ForegroundColor Yellow
            npm install
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        npm run build
        if ($LASTEXITCODE -ne 0) {
            Write-Host "前端打包失败，已中止启动。" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    }
    finally {
        Pop-Location
    }
}

Write-Host "[2/2] 正在启动 Flintway Web 服务..." -ForegroundColor Green
Push-Location $WebRoot
try {
    go run ./cmd/flintway-web
}
finally {
    Pop-Location
}
