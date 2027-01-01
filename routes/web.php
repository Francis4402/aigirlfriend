<?php

use App\Http\Controllers\ConversationController;
use Illuminate\Support\Facades\Route;

Route::inertia('/', 'welcome', ['browserMode' => config('services.yuna.browser_mode')])->name('home');
if (! config('services.yuna.browser_mode')) {
    Route::post('/conversation', ConversationController::class)->middleware('throttle:30,1');
}
