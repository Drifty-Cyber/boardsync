<?php

use App\Http\Controllers\Api\V1\ActivityController;
use App\Http\Controllers\Api\V1\AuthController;
use App\Http\Controllers\Api\V1\BoardController;
use App\Http\Controllers\Api\V1\BoardMemberController;
use App\Http\Controllers\Api\V1\CommentController;
use App\Http\Controllers\Api\V1\RealtimeTicketController;
use App\Http\Controllers\Api\V1\WorkspaceController;
use App\Http\Controllers\Api\V1\WorkspaceMemberController;
use Illuminate\Support\Facades\Route;

Route::prefix('v1')->name('v1.')->group(function () {
    Route::post('auth/register', [AuthController::class, 'register'])
        ->middleware('throttle:register')->name('auth.register');
    Route::post('auth/login', [AuthController::class, 'login'])
        ->middleware('throttle:login')->name('auth.login');

    Route::middleware(['auth:sanctum', 'throttle:api'])->group(function () {
        Route::get('auth/me', [AuthController::class, 'me'])->name('auth.me');
        Route::post('auth/logout', [AuthController::class, 'logout'])->name('auth.logout');

        Route::get('workspaces', [WorkspaceController::class, 'index'])->name('workspaces.index');
        Route::post('workspaces', [WorkspaceController::class, 'store'])
            ->middleware('throttle:workspace-create')->name('workspaces.store');

        Route::whereNumber(['workspace', 'user'])->group(function () {
            Route::get('workspaces/{workspace}', [WorkspaceController::class, 'show'])->name('workspaces.show');
            Route::patch('workspaces/{workspace}', [WorkspaceController::class, 'update'])->name('workspaces.update');
            Route::delete('workspaces/{workspace}', [WorkspaceController::class, 'destroy'])->name('workspaces.destroy');

            Route::get('workspaces/{workspace}/members', [WorkspaceMemberController::class, 'index'])->name('workspaces.members.index');
            Route::post('workspaces/{workspace}/members', [WorkspaceMemberController::class, 'store'])
                ->middleware('throttle:member-add')->name('workspaces.members.store');
            Route::patch('workspaces/{workspace}/members/{user}', [WorkspaceMemberController::class, 'update'])->name('workspaces.members.update');
            Route::delete('workspaces/{workspace}/members/{user}', [WorkspaceMemberController::class, 'destroy'])->name('workspaces.members.destroy');

            Route::post('workspaces/{workspace}/boards', [BoardController::class, 'store'])
                ->middleware('throttle:board-create')->name('boards.store');
        });

        Route::whereUuid('board')->whereNumber(['user', 'comment'])->group(function () {
            Route::get('boards/{board}', [BoardController::class, 'show'])->name('boards.show');
            Route::patch('boards/{board}', [BoardController::class, 'update'])->name('boards.update');
            Route::delete('boards/{board}', [BoardController::class, 'destroy'])->name('boards.destroy');

            Route::get('boards/{board}/members', [BoardMemberController::class, 'index'])->name('boards.members.index');
            Route::post('boards/{board}/members', [BoardMemberController::class, 'store'])
                ->middleware('throttle:member-add')->name('boards.members.store');
            Route::patch('boards/{board}/members/{user}', [BoardMemberController::class, 'update'])->name('boards.members.update');
            Route::delete('boards/{board}/members/{user}', [BoardMemberController::class, 'destroy'])->name('boards.members.destroy');

            Route::post('boards/{board}/realtime-ticket', [RealtimeTicketController::class, 'store'])
                ->middleware('throttle:realtime-ticket')->name('boards.realtime-ticket');

            Route::get('boards/{board}/activity', [ActivityController::class, 'index'])->name('boards.activity');

            Route::get('boards/{board}/cards/{card}/comments', [CommentController::class, 'index'])->name('comments.index');
            Route::post('boards/{board}/cards/{card}/comments', [CommentController::class, 'store'])
                ->middleware('throttle:comments')->name('comments.store');
            Route::delete('boards/{board}/comments/{comment}', [CommentController::class, 'destroy'])->name('comments.destroy');
        });
    });
});
