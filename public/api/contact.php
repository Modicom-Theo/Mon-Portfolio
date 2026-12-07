<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

function respond(int $status, array $body): never
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    header('Allow: POST');
    respond(405, ['error' => 'Méthode non autorisée.']);
}


$config = [];
foreach ([dirname(__DIR__, 2) . '/contact-config.php', __DIR__ . '/config.php'] as $configFile) {
    if (is_file($configFile)) {
        $config = require $configFile;
        break;
    }
}

$apiKey = $config['RESEND_API_KEY'] ?? getenv('RESEND_API_KEY') ?: '';
$to     = $config['CONTACT_TO_EMAIL'] ?? getenv('CONTACT_TO_EMAIL') ?: '';
$from   = $config['CONTACT_FROM_EMAIL'] ?? getenv('CONTACT_FROM_EMAIL') ?: 'Portfolio <onboarding@resend.dev>';

$maxPerIpPerHour = (int) ($config['RATE_LIMIT_PER_HOUR'] ?? 5);
$maxPerDay       = (int) ($config['RATE_LIMIT_PER_DAY'] ?? 50);
$minFillSeconds  = 3;

$turnstileSecret = $config['TURNSTILE_SECRET_KEY'] ?? getenv('TURNSTILE_SECRET_KEY') ?: '';

if ($apiKey === '' || $to === '' || $turnstileSecret === '') {
    error_log('contact.php : RESEND_API_KEY, CONTACT_TO_EMAIL ou TURNSTILE_SECRET_KEY manquant');
    respond(500, ['error' => 'Serveur mal configuré.']);
}

$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
$host   = strtolower($_SERVER['HTTP_HOST'] ?? '');
$originHost = strtolower((string) parse_url($origin, PHP_URL_HOST));
$originPort = parse_url($origin, PHP_URL_PORT);
if ($originPort !== null && $originPort !== false) {
    $originHost .= ':' . $originPort;
}
$allowedOrigins = array_map('strtolower', (array) ($config['ALLOWED_ORIGINS'] ?? []));
if ($origin === '' || ($originHost !== $host && !in_array(strtolower($origin), $allowedOrigins, true))) {
    respond(403, ['error' => 'Origine non autorisée.']);
}

if (stripos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0) {
    respond(415, ['error' => 'Format non supporté.']);
}
$raw = (string) file_get_contents('php://input', false, null, 0, 20000);
$payload = json_decode($raw, true);
if (!is_array($payload)) {
    respond(400, ['error' => 'Requête invalide.']);
}

if (!empty($payload['_gotcha'])) {
    respond(200, ['ok' => true]);
}
$elapsed = $payload['_elapsed'] ?? null;
if (!is_int($elapsed) && !is_float($elapsed)) {
    respond(400, ['error' => 'Requête invalide.']);
}
if ($elapsed < $minFillSeconds * 1000) {
    respond(200, ['ok' => true]);
}

function ipInCidr(string $ip, string $cidr): bool
{
    [$subnet, $bits] = explode('/', $cidr);
    $ipBin = @inet_pton($ip);
    $subnetBin = @inet_pton($subnet);
    if ($ipBin === false || $subnetBin === false || strlen($ipBin) !== strlen($subnetBin)) {
        return false;
    }
    $bits = (int) $bits;
    $bytes = intdiv($bits, 8);
    if (strncmp($ipBin, $subnetBin, $bytes) !== 0) {
        return false;
    }
    $rest = $bits % 8;
    if ($rest === 0) {
        return true;
    }
    $mask = (0xFF << (8 - $rest)) & 0xFF;
    return (ord($ipBin[$bytes]) & $mask) === (ord($subnetBin[$bytes]) & $mask);
}

function clientIp(): string
{
    $remote = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $cfIp = $_SERVER['HTTP_CF_CONNECTING_IP'] ?? '';
    if ($cfIp === '' || !filter_var($cfIp, FILTER_VALIDATE_IP)) {
        return $remote;
    }
    $cloudflare = [
        '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
        '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
        '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
        '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
        '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
        '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
    ];
    foreach ($cloudflare as $cidr) {
        if (ipInCidr($remote, $cidr)) {
            return $cfIp;
        }
    }
    return $remote;
}

function rateLimited(string $key, int $max, int $window): bool
{
    $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'portfolio-contact';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        error_log('contact.php : impossible de créer le dossier de limitation');
        return false;
    }
    $fh = @fopen($dir . DIRECTORY_SEPARATOR . hash('sha256', $key) . '.json', 'c+');
    if ($fh === false) {
        return false;
    }
    flock($fh, LOCK_EX);
    $now = time();
    $hits = json_decode((string) stream_get_contents($fh), true);
    $hits = array_values(array_filter(is_array($hits) ? $hits : [], static fn($t) => is_int($t) && $t > $now - $window));
    $limited = count($hits) >= $max;
    if (!$limited) {
        $hits[] = $now;
        ftruncate($fh, 0);
        rewind($fh);
        fwrite($fh, json_encode($hits));
    }
    flock($fh, LOCK_UN);
    fclose($fh);
    return $limited;
}

$field = static function (string $key, int $max, bool $multiline = false) use ($payload): string {
    $value = $payload[$key] ?? '';
    if (!is_string($value)) {
        return '';
    }
    $value = $multiline
        ? (string) preg_replace('/[^\P{C}\n\t]/u', '', str_replace("\r\n", "\n", $value))
        : (string) preg_replace('/\p{C}+/u', ' ', $value);
    $value = trim($value);
    return preg_match('/^.{0,' . $max . '}/us', $value, $m) ? $m[0] : '';
};

$name    = $field('name', 100);
$email   = $field('email', 200);
$subject = $field('subject', 150);
$message = $field('message', 5000, true);

if ($name === '' || $message === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
    respond(400, ['error' => 'Champs manquants ou invalides.']);
}

$ip = clientIp();

$token = $payload['cf-turnstile-response'] ?? '';
if (!is_string($token) || $token === '' || strlen($token) > 2048) {
    respond(403, ['error' => 'Vérification anti-robot manquante.']);
}
$verifyBody = http_build_query(['secret' => $turnstileSecret, 'response' => $token, 'remoteip' => $ip]);
if (function_exists('curl_init')) {
    $ch = curl_init('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    curl_setopt_array($ch, [
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => $verifyBody,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 10,
    ]);
    $verifyRaw = curl_exec($ch);
} else {
    $verifyRaw = @file_get_contents('https://challenges.cloudflare.com/turnstile/v0/siteverify', false, stream_context_create([
        'http' => [
            'method'  => 'POST',
            'header'  => 'Content-Type: application/x-www-form-urlencoded',
            'content' => $verifyBody,
            'timeout' => 10,
        ],
    ]));
}
$verify = is_string($verifyRaw) ? json_decode($verifyRaw, true) : null;
if (!is_array($verify) || ($verify['success'] ?? false) !== true) {
    error_log('contact.php : Turnstile refusé ' . (is_string($verifyRaw) ? $verifyRaw : 'pas de réponse'));
    respond(403, ['error' => 'Vérification anti-robot échouée.']);
}

if (rateLimited('ip:' . $ip, $maxPerIpPerHour, 3600) || rateLimited('global', $maxPerDay, 86400)) {
    header('Retry-After: 3600');
    respond(429, ['error' => 'Trop de messages. Réessaie plus tard.']);
}

$e = static fn(string $s): string => htmlspecialchars($s, ENT_QUOTES, 'UTF-8');

$html = '<div style="font-family:system-ui,sans-serif;line-height:1.6;color:#14171f">'
    . '<p style="margin:0 0 4px"><strong>' . $e($name) . '</strong> &lt;' . $e($email) . '&gt;</p>'
    . ($subject !== '' ? '<p style="margin:0 0 16px;color:#8a8f9c">' . $e($subject) . '</p>' : '')
    . '<p style="white-space:pre-wrap;border-left:3px solid #e8a33d;padding-left:12px">' . $e($message) . '</p>'
    . '</div>';

$body = json_encode([
    'from'     => $from,
    'to'       => [$to],
    'reply_to' => $email,
    'subject'  => '[Portfolio] ' . ($subject !== '' ? $subject : "Message de $name"),
    'html'     => $html,
    'text'     => "$message\n\n— $name <$email>",
], JSON_UNESCAPED_UNICODE);

$headers = [
    'Authorization: Bearer ' . $apiKey,
    'Content-Type: application/json',
];

if (function_exists('curl_init')) {
    $ch = curl_init('https://api.resend.com/emails');
    curl_setopt_array($ch, [
        CURLOPT_POST           => true,
        CURLOPT_HTTPHEADER     => $headers,
        CURLOPT_POSTFIELDS     => $body,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 15,
    ]);
    $result = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    if ($result === false) {
        error_log('contact.php : erreur cURL ' . curl_error($ch));
    }
} else {
    $result = @file_get_contents('https://api.resend.com/emails', false, stream_context_create([
        'http' => [
            'method'        => 'POST',
            'header'        => implode("\r\n", $headers),
            'content'       => $body,
            'timeout'       => 15,
            'ignore_errors' => true,
        ],
    ]));
    $status = isset($http_response_header[0]) && preg_match('/\s(\d{3})\s/', $http_response_header[0], $m)
        ? (int) $m[1]
        : 0;
}

if ($result === false || $status < 200 || $status >= 300) {
    error_log("contact.php : échec Resend ($status) " . (is_string($result) ? $result : ''));
    respond(502, ['error' => "L'envoi a échoué."]);
}

respond(200, ['ok' => true]);
