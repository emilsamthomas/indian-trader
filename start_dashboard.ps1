# One-click launcher for Thanvish x India Day Trader Terminal
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "Starting FastAPI Backend on http://127.0.0.1:8000 ..." -ForegroundColor Cyan
Start-Process -FilePath "$Root\.venv\Scripts\python.exe" -ArgumentList "-m uvicorn backend.main:app --host 127.0.0.1 --port 8000" -WorkingDirectory $Root

Write-Host "Starting React Vite Terminal on http://localhost:5173 ..." -ForegroundColor Green
Set-Location "$Root\frontend"
npm run dev -- --host 127.0.0.1 --port 5173
