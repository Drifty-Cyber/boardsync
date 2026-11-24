<?php

namespace Database\Seeders;

use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;
use Illuminate\Database\Seeder;
use Illuminate\Support\Str;
use RuntimeException;

/**
 * Local demo data: two users sharing one workspace and board. Passwords are
 * random per run and written to storage/app/private/demo-credentials.txt
 * (gitignored), never hardcoded. Refuses to run in production.
 */
class DemoSeeder extends Seeder
{
    public function run(): void
    {
        if (app()->isProduction()) {
            throw new RuntimeException('The demo seeder never runs in production.');
        }

        $lines = [];
        $users = [];
        foreach (['ada' => 'Ada Lovelace', 'grace' => 'Grace Hopper'] as $handle => $name) {
            $password = Str::password(16, symbols: false).'9a';
            $users[$handle] = User::updateOrCreate(
                ['email' => "{$handle}@boardsync.test"],
                ['name' => $name, 'password' => $password],
            );
            $lines[] = "{$handle}@boardsync.test {$password}";
        }

        $workspace = Workspace::firstOrCreate(['name' => 'Demo workspace', 'owner_id' => $users['ada']->id]);
        $workspace->members()->syncWithoutDetaching([
            $users['ada']->id => ['role' => 'owner'],
            $users['grace']->id => ['role' => 'member'],
        ]);
        Board::firstOrCreate(
            ['workspace_id' => $workspace->id, 'name' => 'Launch plan'],
            ['visibility' => 'workspace', 'created_by' => $users['ada']->id],
        );

        $path = storage_path('app/private/demo-credentials.txt');
        @mkdir(dirname($path), 0700, true);
        file_put_contents($path, implode(PHP_EOL, $lines).PHP_EOL);
        $this->command?->info("Demo users ready. Credentials written to {$path}");
    }
}
