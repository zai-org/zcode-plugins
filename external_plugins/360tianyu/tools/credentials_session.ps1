# Windows PowerShell 5.1+. No Python or third-party modules.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('create', 'check', 'run', 'clear')][string]$Action,
    [ValidateSet('hardening', 'detection', 'both')][string]$Category = 'hardening',
    [string]$Session,
    [string]$BusinessScript
)
$ErrorActionPreference = 'Stop'
Set-PSDebug -Off
Set-StrictMode -Version 2
$allNames = @('TIANYU_JIAGU_API_ID', 'TIANYU_JIAGU_API_KEY', 'TIANYU_SCAN_API_ID', 'TIANYU_SCAN_API_KEY')
$privateDir = $null
$completed = $false

function Get-Names([string]$Kind) {
    switch ($Kind) {
        hardening { return $allNames[0..1] }
        detection { return $allNames[2..3] }
        both { return $allNames }
        default { throw 'Unknown business category.' }
    }
}
function Get-Epoch {
    $epoch = [DateTime]::SpecifyKind([DateTime]'1970-01-01', [DateTimeKind]::Utc)
    return [long][Math]::Floor(([DateTime]::UtcNow - $epoch).TotalSeconds)
}
function Assert-Private([string]$Path, [bool]$Directory) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -ne $Directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid reference type.' }
    $acl = Get-Acl -LiteralPath $Path
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $script:userSid.Value) { throw 'Invalid credential owner.' }
    if ($Directory -and -not $acl.AreAccessRulesProtected) { throw 'Directory ACL inheritance must be disabled.' }
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    $allowed = $false
    foreach ($rule in $rules) {
        if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow) {
            if ($rule.IdentityReference.Value -ne $script:userSid.Value) { throw 'Credential ACL grants another identity access.' }
            $allowed = $true
        }
    }
    if (-not $allowed) { throw 'No private credential access rule.' }
}
function Read-Session {
    if (-not [IO.Path]::IsPathRooted($Session)) { throw 'An absolute credential reference is required.' }
    $script:resolvedSession = [IO.Path]::GetFullPath($Session)
    if ([IO.Path]::GetFileName($script:resolvedSession) -notmatch '^360tianyu-credentials\.[a-f0-9]{32}$') { throw 'Unknown credential reference.' }
    Assert-Private $script:resolvedSession $true
    $file = Join-Path $script:resolvedSession 'session.json'
    Assert-Private $file $false
    $entries = @(Get-ChildItem -LiteralPath $script:resolvedSession -Force)
    if ($entries.Count -ne 1 -or $entries[0].Name -ne 'session.json' -or $entries[0].Length -gt 65536) { throw 'Unexpected credential directory contents.' }
    $script:record = [IO.File]::ReadAllText($file) | ConvertFrom-Json
    if (($script:record.PSObject.Properties.Name | Sort-Object) -join ',' -ne 'category,credentials,expires_at,format') { throw 'Invalid credential metadata.' }
    if ($script:record.format -ne '360tianyu-session-v1' -or $script:record.category -notin @('hardening', 'detection', 'both')) { throw 'Invalid credential metadata.' }
    if ([string]$script:record.expires_at -notmatch '^\d{10,11}$') { throw 'Invalid expiry.' }
    $expected = @(Get-Names $script:record.category | Sort-Object)
    if (($script:record.credentials.PSObject.Properties.Name | Sort-Object) -join ',' -ne ($expected -join ',')) { throw 'Invalid credential fields.' }
}
function Clear-Session {
    Remove-Item -LiteralPath (Join-Path $script:resolvedSession 'session.json') -Force
    [IO.Directory]::Delete($script:resolvedSession)
}
function Get-PlainValue([string]$Encrypted) {
    $secure = ConvertTo-SecureString -String $Encrypted
    $pointer = [IntPtr]::Zero
    try {
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    } finally {
        if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
        $secure.Dispose()
    }
}

try {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'This helper requires Windows.' }
    $script:userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $names = @(Get-Names $Category)
    if ($Action -eq 'create') {
        if ($Session -or $BusinessScript) { throw 'Unexpected create argument.' }
        if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected -or [Console]::IsErrorRedirected) { throw 'Use an independent local interactive terminal.' }
        $privateDir = Join-Path ([IO.Path]::GetTempPath()) ('360tianyu-credentials.' + [Guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($privateDir)
        $acl = New-Object Security.AccessControl.DirectorySecurity
        $acl.SetOwner($script:userSid)
        $acl.SetAccessRuleProtection($true, $false)
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($script:userSid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
        Set-Acl -LiteralPath $privateDir -AclObject $acl
        Assert-Private $privateDir $true
        $values = [ordered]@{}
        foreach ($name in $names) {
            $secure = Read-Host -Prompt "Enter $name (hidden)" -AsSecureString
            try {
                if ($secure.Length -eq 0) { throw 'Empty credential refused.' }
                $values[$name] = ConvertFrom-SecureString -SecureString $secure
            } finally { $secure.Dispose() }
        }
        $expires = (Get-Epoch) + 3600
        $data = [ordered]@{ format = '360tianyu-session-v1'; category = $Category; expires_at = $expires; credentials = $values }
        [IO.File]::WriteAllText((Join-Path $privateDir 'session.json'), ($data | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding($false)))
        $Session = $privateDir
        Read-Session
        $completed = $true
        Write-Output "Temporary credential reference: $privateDir"
        Write-Output "Expires at Unix time: $expires"
        exit 0
    }
    if (-not $Session) { throw 'A temporary credential reference is required.' }
    if ($Action -ne 'run' -and $BusinessScript) { throw 'Unexpected business script argument.' }
    Read-Session
    if ($Action -eq 'clear') { Clear-Session; Write-Output '{"cleared":true}'; exit 0 }
    $now = Get-Epoch
    if ([long]$script:record.expires_at -le $now) {
        Clear-Session
        Write-Output '{"ready":false,"state":"expired","cleared":true}'
        exit 1
    }
    if ([long]$script:record.expires_at -gt ($now + 3600)) { throw 'Invalid credential lifetime.' }
    if ($script:record.category -ne 'both' -and $script:record.category -ne $Category) { throw 'Credential category mismatch.' }
    $plain = @{}
    try {
        foreach ($name in $names) {
            $value = Get-PlainValue $script:record.credentials.$name
            if ([string]::IsNullOrEmpty($value) -or $value.Contains("`n") -or $value.Contains("`r")) { throw 'Invalid credential value.' }
            $plain[$name] = $value
        }
        if ($Action -eq 'check') {
            $fields = [ordered]@{}
            foreach ($name in $names) { $fields[$name] = $true }
            [ordered]@{ source = 'temporary'; category = $Category; fields = $fields; ready = $true; expires_at = $script:record.expires_at } | ConvertTo-Json -Compress
            exit 0
        }
        if (-not $BusinessScript -or -not [IO.Path]::IsPathRooted($BusinessScript)) { throw 'An absolute business script path is required.' }
        $scriptFile = Get-Item -LiteralPath $BusinessScript
        if ($scriptFile.PSIsContainer -or $scriptFile.Extension -ne '.ps1' -or ($scriptFile.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'An authorized PowerShell business script is required.' }
        $previous = @{}
        try {
            foreach ($name in $allNames) {
                $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
                [Environment]::SetEnvironmentVariable($name, $null, 'Process')
            }
            foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $plain[$name], 'Process') }
            $global:LASTEXITCODE = 0
            $redactNames = @($names | Sort-Object { $plain[$_].Length } -Descending)
            # Text only: merge streams and mask exact credential values. Never stream files here.
            & $scriptFile.FullName *>&1 | ForEach-Object {
                $line = [string]$_
                foreach ($name in $redactNames) { $line = $line.Replace($plain[$name], '[REDACTED]') }
                Write-Output $line
            }
            $result = $global:LASTEXITCODE
        } finally {
            foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
        }
        exit $result
    } finally {
        $value = $null
        $plain.Clear()
    }
} catch {
    # Do not serialize exceptions: they may embed input or business output.
    [Console]::Error.WriteLine('Temporary credential operation unavailable or invalid; no credential values returned. Check the platform, permissions, reference, category and expiry.')
    exit 2
} finally {
    if ($privateDir -and -not $completed) {
        $candidate = Join-Path $privateDir 'session.json'
        if (Test-Path -LiteralPath $candidate) { Remove-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue }
        try { [IO.Directory]::Delete($privateDir) } catch { }
    }
}
