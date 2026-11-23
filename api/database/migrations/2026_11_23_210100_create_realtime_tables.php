<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Tables shared with the real-time server (ADR 0002). Laravel owns the schema;
 * the real-time server reads tickets and writes documents, projections and activity.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('realtime_tickets', function (Blueprint $table) {
            $table->id();
            // SHA-256 hex of the ticket; the ticket itself is never stored.
            $table->char('token_hash', 64)->unique();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->string('user_name', 80);
            $table->string('role', 16);
            $table->timestamp('expires_at');
            $table->timestamp('used_at')->nullable();
            $table->timestamp('created_at')->useCurrent();
            $table->index('expires_at');
        });

        // Compacted Yjs state: one row per board.
        Schema::create('board_docs', function (Blueprint $table) {
            $table->foreignUuid('board_id')->primary()->constrained()->cascadeOnDelete();
            $table->binary('state');
            $table->unsignedBigInteger('last_update_id')->default(0);
            $table->timestamp('compacted_at')->useCurrent();
        });

        // Append-only log of merged updates since the last compaction.
        Schema::create('board_doc_updates', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->binary('update');
            $table->timestamp('created_at')->useCurrent();
            $table->index(['board_id', 'id']);
        });

        // Point-in-time copies for recovery.
        Schema::create('board_doc_snapshots', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->binary('state');
            $table->string('reason', 32);
            $table->timestamp('created_at')->useCurrent();
            $table->index(['board_id', 'id']);
        });

        // Read projections of the Yjs document, written by the real-time server.
        Schema::create('board_lists', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->string('title', 200);
            $table->string('position', 64);
            $table->boolean('archived')->default(false);
            $table->timestamp('updated_at')->useCurrent();
            $table->index('board_id');
        });

        Schema::create('board_cards', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->uuid('list_id')->nullable();
            $table->string('title', 500);
            $table->string('position', 64);
            $table->boolean('archived')->default(false);
            $table->timestamp('updated_at')->useCurrent();
            $table->index('board_id');
        });

        Schema::create('activities', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->foreignId('user_id')->nullable()->constrained()->nullOnDelete();
            $table->string('type', 40);
            $table->string('subject_id', 64)->nullable();
            $table->jsonb('data')->default(DB::raw("'{}'::jsonb"));
            $table->timestamp('created_at')->useCurrent();
            $table->index(['board_id', 'id']);
        });

        Schema::create('comments', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->uuid('card_id');
            $table->foreignId('user_id')->nullable()->constrained()->nullOnDelete();
            $table->text('body');
            $table->timestamps();
            $table->softDeletes();
            $table->index(['board_id', 'card_id', 'id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('comments');
        Schema::dropIfExists('activities');
        Schema::dropIfExists('board_cards');
        Schema::dropIfExists('board_lists');
        Schema::dropIfExists('board_doc_snapshots');
        Schema::dropIfExists('board_doc_updates');
        Schema::dropIfExists('board_docs');
        Schema::dropIfExists('realtime_tickets');
    }
};
