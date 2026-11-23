<?php

namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\Middleware\TrustProxies;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;
use Illuminate\Validation\Rules\Password;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        //
    }

    public function boot(): void
    {
        Model::shouldBeStrict(! $this->app->isProduction());

        Password::defaults(function () {
            $rule = Password::min(10)->letters()->numbers();

            return $this->app->isProduction() ? $rule->uncompromised() : $rule;
        });

        // Only the web app's server may forward client IPs (ADR 0001).
        TrustProxies::at(config('boardsync.trusted_proxies'));

        $this->configureRateLimiting();
    }

    private function configureRateLimiting(): void
    {
        RateLimiter::for('api', fn (Request $request) => Limit::perMinute(240)
            ->by('api:'.($request->user()?->id ?: $request->ip())));

        RateLimiter::for('login', function (Request $request) {
            $email = mb_strtolower(trim((string) $request->input('email')));

            return [
                // Account + IP: stops fast guessing from one place.
                Limit::perMinute(5)->by('login:pair:'.sha1($email.'|'.$request->ip())),
                // Account from anywhere: caps distributed guessing against one account.
                Limit::perHour(30)->by('login:account:'.sha1($email)),
                // IP across accounts: caps credential stuffing from one source.
                Limit::perMinute(30)->by('login:ip:'.$request->ip()),
            ];
        });

        RateLimiter::for('register', fn (Request $request) => Limit::perHour(10)
            ->by('register:ip:'.$request->ip()));

        RateLimiter::for('workspace-create', fn (Request $request) => Limit::perHour(20)
            ->by('workspace-create:'.$request->user()?->id));

        RateLimiter::for('board-create', fn (Request $request) => Limit::perHour(60)
            ->by('board-create:'.$request->user()?->id));

        // Adding members by email could be used to probe which emails have accounts.
        RateLimiter::for('member-add', fn (Request $request) => [
            Limit::perMinute(10)->by('member-add:m:'.$request->user()?->id),
            Limit::perHour(60)->by('member-add:h:'.$request->user()?->id),
        ]);

        // A reconnecting tab asks for one ticket per attempt; backoff keeps honest clients far below this.
        RateLimiter::for('realtime-ticket', fn (Request $request) => [
            Limit::perMinute(30)->by('realtime-ticket:'.$request->user()?->id),
        ]);

        RateLimiter::for('comments', fn (Request $request) => [
            Limit::perMinute(20)->by('comments:m:'.$request->user()?->id),
            Limit::perHour(300)->by('comments:h:'.$request->user()?->id),
        ]);
    }
}
