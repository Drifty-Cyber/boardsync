<?php

use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schedule;

Artisan::command('realtime:prune-tickets', function () {
    $deleted = DB::table('realtime_tickets')->where('expires_at', '<', now()->subHour())->delete();
    $this->info("Pruned {$deleted} expired tickets.");
})->purpose('Delete real-time tickets that expired more than an hour ago');

Schedule::command('realtime:prune-tickets')->hourly();

Artisan::command('boardsync:ensure-schema', function () {
    // The first schema on the search path is where migrations create tables.
    $schema = trim(explode(',', (string) config('database.connections.pgsql.search_path'))[0] ?? '');
    if ($schema === '' || $schema === 'public') {
        $this->info('Using the public schema; nothing to create.');

        return 0;
    }
    // Identifiers cannot be bound as parameters, so only plain lowercase names are accepted.
    if (preg_match('/^[a-z_][a-z0-9_]{0,62}$/', $schema) !== 1) {
        $this->error('DB_SEARCH_PATH must start with a plain lowercase schema name.');

        return 1;
    }
    DB::connection('pgsql')->statement('CREATE SCHEMA IF NOT EXISTS "'.$schema.'"');
    $this->info("Schema {$schema} is ready.");

    return 0;
})->purpose('Create the schema named first in DB_SEARCH_PATH if it does not exist (never drops anything)');
