<?php

/**
 * Stand-in for the Bunny Stream API, run by PHP's built-in server in BunnyStreamClientTest.
 * Appends what it received to the file named by BUNNY_TEST_LOG (one JSON line per request)
 * and answers like Bunny: JSON for reads and writes, 404 for anything with `missing` in the address.
 */

$body = file_get_contents('php://input');
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);

file_put_contents(getenv('BUNNY_TEST_LOG'), json_encode([
    'method'  => $_SERVER['REQUEST_METHOD'],
    'path'    => $path,
    'query'   => $_GET,
    'headers' => array_change_key_case(getallheaders(), CASE_LOWER),
    'length'  => strlen($body),
    'sha1'    => sha1($body),
    'body'    => strlen($body) < 2000 ? $body : null,
]) . "\n", FILE_APPEND | LOCK_EX);

header('Content-Type: application/json');

if (str_contains($_SERVER['REQUEST_URI'], 'missing')) {
    http_response_code(404);
    echo json_encode(['message' => 'Not found']);
    return;
}

if (str_ends_with($path, '/collections') && $_SERVER['REQUEST_METHOD'] === 'GET') {
    echo json_encode(['totalItems' => 1, 'items' => [['guid' => 'col-1', 'name' => 'existing', 'videoCount' => 2]]]);
    return;
}

if (str_ends_with($path, '/videos') && $_SERVER['REQUEST_METHOD'] === 'GET') {
    echo json_encode(['totalItems' => 1, 'items' => [['guid' => 'old-1', 'title' => 'Clip.mp4', 'collectionId' => 'col-1']]]);
    return;
}

echo json_encode(['guid' => 'vid-1', 'title' => 'clip.mp4', 'videoCount' => 2, 'success' => true]);
