<?php

namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Symfony\Component\HttpFoundation\StreamedResponse;

class ConversationController extends Controller
{
    public function __invoke(Request $request): StreamedResponse
    {
        $input = $request->validate([
            'text' => ['required_without:audio', 'prohibits:audio', 'string', 'max:600'],
            'audio' => ['required_without:text', 'prohibits:text', 'string', 'max:1280000'],
            'sound' => ['required', 'boolean'],
            'history' => ['present', 'array', 'list', 'max:10'],
            'history.*' => ['array:role,text'],
            'history.*.role' => ['required', 'in:user,assistant'],
            'history.*.text' => ['required', 'string', 'max:600'],
        ]);

        if (isset($input['audio'])) {
            $bytes = base64_decode($input['audio'], true);
            abort_if($bytes === false || strlen($bytes) % 2 !== 0, 422);
        }

        return response()->stream(function () use ($input) {
            try {
                $response = Http::connectTimeout(2)
                    ->timeout(90)
                    ->withOptions(['stream' => true, 'read_timeout' => 90])
                    ->post('http://127.0.0.1:'.config('services.yuna.port').'/turn', $input)
                    ->throw();

                $body = $response->toPsrResponse()->getBody();
                while (! $body->eof() && ! connection_aborted()) {
                    echo $body->read(8192);
                    if (ob_get_level()) {
                        ob_flush();
                    }
                    flush();
                }
                $body->close();
            } catch (\Throwable $error) {
                report($error);
                echo "\n{\"type\":\"error\"}\n";
            }
        }, 200, [
            'Content-Type' => 'application/x-ndjson',
            'Cache-Control' => 'no-store',
            'X-Accel-Buffering' => 'no',
        ]);
    }
}
