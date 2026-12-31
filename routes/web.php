<?php

use App\Http\Controllers\ConversationController;
use Illuminate\Support\Facades\Route;

Route::inertia('/', 'welcome')->name('home');
Route::post('/conversation', ConversationController::class)->middleware('throttle:30,1');
