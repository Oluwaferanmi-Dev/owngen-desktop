# OwnGen image-model test kit (Windows, NVIDIA).
# Downloads the stable-diffusion.cpp engine + Z-Image-Turbo model files, makes a set of test pictures,
# and records speed and memory use. Nothing is installed; delete this folder to remove everything.
# Works with Windows PowerShell 5.1 (built into Windows 10/11).

$ErrorActionPreference = 'Stop'
$ProgressPreference    = 'SilentlyContinue'
$Root = $PSScriptRoot
if (-not $Root) { $Root = Split-Path -Parent $MyInvocation.MyCommand.Path }
$DlDir  = Join-Path $Root 'downloads'
$EngDir = Join-Path $Root 'engine'
$ModDir = Join-Path $Root 'models'
$OutDir = Join-Path $Root 'results'
$GB = 1GB

# ---- what we download (pinned versions, checked by size and SHA-256) -------------------------------------
$SD  = 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1218-1f84309'
$ZI  = 'https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/c61c0e422dc8b541b7548cf33a4ef8302b0f8085'
$QW  = 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9'
$VAE = 'https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/vae'
$F = @{
  engine = @{ Name='sd-master-1f84309-bin-win-cuda12-x64.zip'; Url="$SD/sd-master-1f84309-bin-win-cuda12-x64.zip"; Dir=$DlDir; Size=441720417;  Sha='a2b64be767e49fb3aba6be3a48338589face9b4146c632be399e188593de0787' }
  cudart = @{ Name='cudart-sd-bin-win-cu12-x64.zip';           Url="$SD/cudart-sd-bin-win-cu12-x64.zip";           Dir=$DlDir; Size=563452046;  Sha='fe20366827d357c00797eebb58244dddab7fd9a348d70090c3871004c320f38d' }
  vae    = @{ Name='ae.safetensors';                           Url="$VAE/ae.safetensors";                          Dir=$ModDir; Size=335304388; Sha='afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38' }
  zq3    = @{ Name='z_image_turbo-Q3_K.gguf';                  Url="$ZI/z_image_turbo-Q3_K.gguf";                  Dir=$ModDir; Size=3143559104; Sha='4b44bdaa7814f20d7cf144e3939bd93aa32f50660204dd0c2aea5c5376232980' }
  zq8    = @{ Name='z_image_turbo-Q8_0.gguf';                  Url="$ZI/z_image_turbo-Q8_0.gguf";                  Dir=$ModDir; Size=6577440704; Sha='df1c5baa86d1398c979495a6072dbcee79444fdb884a2445582ba0769c44e9a1' }
  qq4    = @{ Name='Qwen3-4B-Instruct-2507-Q4_K_M.gguf';       Url="$QW/Qwen3-4B-Instruct-2507-Q4_K_M.gguf";       Dir=$ModDir; Size=2497281120; Sha='3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597' }
  qq8    = @{ Name='Qwen3-4B-Instruct-2507-Q8_0.gguf';         Url="$QW/Qwen3-4B-Instruct-2507-Q8_0.gguf";         Dir=$ModDir; Size=4280405600; Sha='391c1e410fd9f4cf2de2b510273b56a84c19ce18f4fa3bfb3774031dac4ef068' }
}

# ---- what we generate -------------------------------------------------------------------------------------
$Prompts = @(
  @{ Id='fox';    Text='a red fox in snow, photograph' },
  @{ Id='coffee'; Text='a woman in her 30s drinking coffee by a window, soft morning light, photograph' },
  @{ Id='lagos';  Text='warm evening light on a Lagos street, market stalls, golden hour, photograph' },
  @{ Id='hands';  Text='close-up photograph of two hands holding a cup of tea, natural light' },
  @{ Id='poster'; Text='a colorful poster with the words GRAND OPENING in bold letters, flat design' }
)
$Seed = 7
$Steps = 8
$TimeoutSec = 1500

function Say($t) { Write-Host $t }
function Fail($t) { Write-Host ''; Write-Host "PROBLEM: $t" -ForegroundColor Red; throw $t }

# ---- machine info ------------------------------------------------------------------------------------------
Say '=== OwnGen image-model test ==='
Say ''
$nv = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if (-not $nv) { Fail 'nvidia-smi was not found. This test needs an NVIDIA GPU with a current driver installed.' }
$gpuLine = (& nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits | Select-Object -First 1)
$gp = $gpuLine -split ',\s*'
$GpuName = $gp[0]; $VramMb = [int]$gp[1]; $Driver = $gp[2]
$Os = 'unknown'; $RamGb = 0; $Cpu = 'unknown'
try {
  $Os = (Get-CimInstance Win32_OperatingSystem).Caption
  $RamGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
  $Cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
} catch { }
Say "GPU:    $GpuName, $VramMb MB, driver $Driver"
Say "RAM:    $RamGb GB"
Say "CPU:    $Cpu"
Say "System: $Os"
Say ''

function Free-GB($path) {
  try { $d = (Get-Item $path).PSDrive; return [math]::Round($d.Free / 1GB, 1) } catch { return 999 }
}

# ---- which versions to test --------------------------------------------------------------------------------
New-Item -ItemType Directory -Force -Path $DlDir, $EngDir, $ModDir, $OutDir | Out-Null
$profiles = @(@{ Id='small'; Label='SMALL (for 4-6 GB cards)'; Diff='zq3'; Llm='qq4' })
if ($VramMb -ge 7000) {
  Say "Your card has $([math]::Round($VramMb/1024)) GB, so we can also test the HIGH-QUALITY version."
  Say 'That is an extra download of about 11 GB.'
  $ans = Read-Host 'Test the high-quality version too? (Y/N, default Y)'
  if ($ans -notmatch '^[nN]') { $profiles += @{ Id='high'; Label='HIGH (for 8 GB+ cards)'; Diff='zq8'; Llm='qq8' } }
}
$need = @('engine','cudart','vae')
foreach ($p in $profiles) { $need += $p.Diff; $need += $p.Llm }
$needGb = 0; foreach ($k in ($need | Select-Object -Unique)) { $needGb += $F[$k].Size / 1GB }
$freeGb = Free-GB $Root
Say ("Downloads: about {0:N1} GB. Free space on this drive: {1} GB." -f $needGb, $freeGb)
if ($freeGb -lt ($needGb + 4)) { Fail "Not enough free disk space. Free up about $([math]::Ceiling($needGb + 4 - $freeGb)) GB, or move this folder to a bigger drive." }
Say ''

# ---- download + verify -------------------------------------------------------------------------------------
$curl = Get-Command curl.exe -ErrorAction SilentlyContinue
if (-not $curl) { Fail 'curl.exe was not found (it is built into Windows 10 version 1803 and newer). Update Windows and try again.' }

function Get-Verified($key) {
  $f = $F[$key]
  $dest = Join-Path $f.Dir $f.Name
  $mark = "$dest.verified"
  if ((Test-Path $mark) -and (Test-Path $dest) -and ((Get-Item $dest).Length -eq $f.Size)) { Say "  already have $($f.Name)"; return $dest }
  Say ("  {0}  ({1:N1} GB)" -f $f.Name, ($f.Size / 1GB))
  for ($try = 1; $try -le 6; $try++) {
    $have = 0; if (Test-Path $dest) { $have = (Get-Item $dest).Length }
    if ($have -eq $f.Size) { break }
    if ($have -gt $f.Size) { Remove-Item $dest -Force }
    & curl.exe -L --fail --retry 3 --retry-delay 3 -C - --progress-bar -o $dest $f.Url
    Start-Sleep -Seconds 2
  }
  if (-not (Test-Path $dest) -or (Get-Item $dest).Length -ne $f.Size) { Fail "Download of $($f.Name) did not finish. Check your internet and run START-HERE again; it will carry on where it stopped." }
  Say '  checking file...'
  $h = (Get-FileHash -Algorithm SHA256 -Path $dest).Hash.ToLower()
  if ($h -ne $f.Sha) { Remove-Item $dest -Force; Fail "$($f.Name) arrived damaged. It was deleted; run START-HERE again." }
  Set-Content -Path $mark -Value $h
  return $dest
}

Say 'Step 1 of 3: getting the files (this is the long part; you can run it again if it stops)'
$paths = @{}
foreach ($k in ($need | Select-Object -Unique)) { $paths[$k] = Get-Verified $k }

$sdExe = Join-Path $EngDir 'sd-cli.exe'
if (-not (Test-Path (Join-Path $EngDir 'ggml-cuda.dll')) -or -not (Test-Path (Join-Path $EngDir 'cudart64_12.dll')) -or -not (Test-Path $sdExe)) {
  Say '  unpacking the engine...'
  & tar.exe -xf $paths['engine'] -C $EngDir
  & tar.exe -xf $paths['cudart'] -C $EngDir
}
if (-not (Test-Path $sdExe)) { Fail 'sd-cli.exe is missing after unpacking. Delete the "engine" folder and run START-HERE again.' }
Say ''

# ---- run one picture ---------------------------------------------------------------------------------------
function Q($s) { '"' + ($s -replace '"', '\"') + '"' }
function Mem-Used { try { [int]((& nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits | Select-Object -First 1).Trim()) } catch { 0 } }
function Grab($text, $pattern) { $m = [regex]::Match($text, $pattern); if ($m.Success) { return [double]$m.Groups[1].Value } return $null }

$Results = New-Object System.Collections.ArrayList

function Run-One($profile, $prompt, $w, $h) {
  $name = "$($profile.Id)-$($prompt.Id)-${w}x${h}"
  $png = Join-Path $OutDir "$name.png"
  $logO = Join-Path $OutDir "$name.log.txt"
  $logE = Join-Path $OutDir "$name.err.txt"
  Remove-Item $png, $logO, $logE -Force -ErrorAction SilentlyContinue
  $arg = '--diffusion-model {0} --vae {1} --llm {2} -p {3} --cfg-scale 1.0 --steps {4} -H {5} -W {6} -s {7} -o {8} --offload-to-cpu --attn-type off,diffusion=flash -v' -f `
    (Q $paths[$profile.Diff]), (Q $paths['vae']), (Q $paths[$profile.Llm]), (Q $prompt.Text), $Steps, $h, $w, $Seed, (Q $png)
  $base = Mem-Used
  $peakV = $base; $peakR = 0
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $proc = Start-Process -FilePath $sdExe -ArgumentList $arg -WorkingDirectory $EngDir -NoNewWindow -PassThru -RedirectStandardOutput $logO -RedirectStandardError $logE
  $timedOut = $false
  while (-not $proc.HasExited) {
    Start-Sleep -Milliseconds 700
    $v = Mem-Used; if ($v -gt $peakV) { $peakV = $v }
    try { $proc.Refresh(); $r = [math]::Round($proc.WorkingSet64 / 1MB); if ($r -gt $peakR) { $peakR = $r } } catch { }
    if ($sw.Elapsed.TotalSeconds -gt $TimeoutSec) { $timedOut = $true; try { $proc.Kill() } catch { }; break }
  }
  try { $proc.WaitForExit() } catch { }
  $sw.Stop()
  $code = $null; try { $code = $proc.ExitCode } catch { }
  $text = ''
  foreach ($lf in @($logO, $logE)) { if (Test-Path $lf) { $text += (Get-Content $lf -Raw -ErrorAction SilentlyContinue) } }
  $enc = Grab $text 'encode_prompt completed in ([0-9.]+) ms'
  $smp = Grab $text 'sample completed in ([0-9.]+) s'
  $dec = Grab $text 'vae_decode completed in ([0-9.]+) s'
  $gen = $null
  if ($null -ne $smp) {
    $gen = $smp
    if ($null -ne $dec) { $gen += $dec }
    if ($null -ne $enc) { $gen += $enc / 1000 }
    $gen = [math]::Round($gen, 1)
  }
  $ok = (Test-Path $png)
  $note = ''
  if ($timedOut) { $note = 'stopped after 25 minutes' }
  elseif (-not $ok) {
    $note = 'no picture made'
    if ($text -match '(?i)out of memory|cudaMalloc|failed to allocate') { $note = 'ran out of memory' }
  }
  $row = [pscustomobject]@{
    Version = $profile.Id; Picture = $prompt.Id; Size = "${w}x${h}"
    Seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1)
    GenSeconds = $gen
    PeakVramMB = $peakV; VramBeforeMB = $base; PeakRamMB = $peakR
    Made = $ok; Note = $note
  }
  [void]$Results.Add($row)
  $status = 'OK'; if (-not $ok) { $status = "FAILED ($note)" }
  Say ("  {0,-28} {1,7:N1} s   VRAM peak {2,5} MB   {3}" -f $name, $row.Seconds, $peakV, $status)
  return $row
}

# ---- run everything ----------------------------------------------------------------------------------------
Say 'Step 2 of 3: making pictures (do not use the GPU for anything else meanwhile)'
foreach ($p in $profiles) {
  Say ''
  Say "Version: $($p.Label)"
  $first = Run-One $p $Prompts[0] 512 512
  $slow = (-not $first.Made) -or ($first.Seconds -gt 300)
  if ($slow) {
    Say '  (slow or failed on the first picture, so only a short set is run for this version)'
    if ($first.Made) { foreach ($pr in $Prompts[1..1]) { [void](Run-One $p $pr 512 512) } }
    continue
  }
  foreach ($pr in $Prompts[1..($Prompts.Count - 1)]) { [void](Run-One $p $pr 512 512) }
  foreach ($pr in @($Prompts[0], $Prompts[1])) { [void](Run-One $p $pr 1024 1024) }
}

# ---- write the report --------------------------------------------------------------------------------------
Say ''
Say 'Step 3 of 3: writing the report'
$report = New-Object System.Text.StringBuilder
[void]$report.AppendLine('OwnGen image-model test report')
[void]$report.AppendLine("Date:   $(Get-Date -Format 's')")
[void]$report.AppendLine("GPU:    $GpuName, $VramMb MB, driver $Driver")
[void]$report.AppendLine("RAM:    $RamGb GB")
[void]$report.AppendLine("CPU:    $Cpu")
[void]$report.AppendLine("System: $Os")
[void]$report.AppendLine("Engine: stable-diffusion.cpp master-1218-1f84309 (CUDA 12), model Z-Image-Turbo, $Steps steps, seed $Seed")
[void]$report.AppendLine('')
[void]$report.AppendLine('Seconds = whole run including loading the model from disk (every picture reloads it in this test).')
[void]$report.AppendLine('GenSeconds = the engine''s own time for making the picture (closer to what the app would feel after the first picture).')
[void]$report.AppendLine('PeakVramMB = highest GPU memory in use during the run (includes Windows and other apps).')
[void]$report.AppendLine('')
[void]$report.AppendLine(($Results | Format-Table -AutoSize | Out-String -Width 200))
$reportPath = Join-Path $OutDir 'REPORT.txt'
Set-Content -Path $reportPath -Value $report.ToString() -Encoding UTF8
$Results | Export-Csv -Path (Join-Path $OutDir 'report.csv') -NoTypeInformation -Encoding UTF8

$zip = Join-Path $Root 'OwnGen-ImageTest-Results.zip'
Remove-Item $zip -Force -ErrorAction SilentlyContinue
try { Compress-Archive -Path (Join-Path $OutDir '*') -DestinationPath $zip -Force } catch { Say "Could not make the zip: $_" }

Say ''
Say 'DONE.'
Say "  Pictures and report are in: $OutDir"
if (Test-Path $zip) { Say "  Please send this file back: $zip" }
try { Start-Process explorer.exe $OutDir } catch { }
