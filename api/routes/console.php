<?php

use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schedule;

Artisan::command('realtime:prune-tickets', function () {
    $deleted = DB::table('realtime_tickets')->where('expires_at', '<', now()->subHour())->delete();
    $this->info("Pruned {$deleted} expired tickets.");
})->purpose('Delete real-time tickets that expired more than an hour ago');

Schedule::command('realtime:prune-tickets')->hourly();
