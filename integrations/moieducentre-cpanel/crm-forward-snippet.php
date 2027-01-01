<?php
/**
 * Moi Educational Centre (www.moieducentre.ac.ke) -> PREMIUM EDUCATIONAL INSTITUTION CRM Bridge
 *
 * Paste this helper block into `public_html/api/submit-form.php` right BEFORE the final
 * `echo json_encode(...)` response so every website form submission (Admissions Applications,
 * Contact Forms, School Visits, AI Assistant Callback Requests, Careers & Talent Pool + CVs)
 * is forwarded live to the CRM without affecting existing email delivery.
 *
 * Configure `MEC_CRM_WEBHOOK_SECRET` via cPanel environment or replace the placeholder below
 * with your configured WEBSITE_WEBHOOK_SECRET.
 */

function mec_forward_to_crm(string $rawJsonOrEmpty, array $postData = [], array $files = []): array {
    $crmUrl = 'https://educrm-snowy.vercel.app/api/webhooks/website';
    $secret = getenv('MEC_CRM_WEBHOOK_SECRET') ?: 'PASTE_YOUR_WEBSITE_WEBHOOK_SECRET_HERE';

    if (!function_exists('curl_init')) {
        return ['forwarded' => false, 'reason' => 'curl_unavailable'];
    }

    $ch = curl_init($crmUrl);
    $headers = [
        'Accept: application/json',
        'X-MEC-Webhook-Secret: ' . $secret,
    ];

    $hasFiles = false;
    foreach ($files as $f) {
        if (!empty($f['tmp_name']) && is_uploaded_file($f['tmp_name'])) {
            $hasFiles = true;
            break;
        }
    }

    if ($hasFiles) {
        $multipart = [];
        foreach ($postData as $k => $v) {
            $multipart[$k] = is_array($v) ? json_encode($v) : (string)$v;
        }
        foreach ($files as $field => $f) {
            if (!empty($f['tmp_name']) && is_uploaded_file($f['tmp_name'])) {
                $multipart[$field] = new CURLFile(
                    $f['tmp_name'],
                    $f['type'] ?? 'application/octet-stream',
                    $f['name'] ?? ($field . '.pdf')
                );
            }
        }
        curl_setopt($ch, CURLOPT_POSTFIELDS, $multipart);
    } else {
        $body = trim($rawJsonOrEmpty) !== ''
            ? $rawJsonOrEmpty
            : json_encode($postData, JSON_UNESCAPED_UNICODE);
        $headers[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    }

    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => 8,
        CURLOPT_SSL_VERIFYPEER => true,
    ]);

    $resp = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err  = curl_error($ch);
    curl_close($ch);

    return [
        'forwarded' => $code >= 200 && $code < 300,
        'status' => $code,
        'error' => $err ?: null,
        'response' => $resp ? json_decode($resp, true) : null,
    ];
}

// Example call right before sending your JSON response in public_html/api/submit-form.php:
// $crmSync = mec_forward_to_crm($rawInput ?? file_get_contents('php://input'), $_POST, $_FILES);
