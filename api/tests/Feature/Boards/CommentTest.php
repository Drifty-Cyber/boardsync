<?php

use App\Models\Activity;
use App\Models\Board;
use App\Models\Comment;
use App\Models\User;
use Illuminate\Support\Str;

it('lets editors comment on cards that exist on the board', function () {
    $events = fakeBoardEvents();
    $board = Board::factory()->create();
    $editor = addToWorkspace($board->workspace);
    $card = (string) Str::uuid();
    projectCard($board, $card, 'Ship it');

    $this->postJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", ['body' => '  <script>alert(1)</script> hi  '], bearer($editor))
        ->assertCreated()
        ->assertJsonPath('data.body', '<script>alert(1)</script> hi')
        ->assertJsonPath('data.user.id', $editor->id);

    $this->getJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", bearer($editor))
        ->assertOk()->assertJsonCount(1, 'data');

    expect(Activity::where('type', 'comment.added')->first()->data['card_title'])->toBe('Ship it');
    expect($events->ofType('comments_changed'))->toBe([['type' => 'comments_changed', 'board_id' => $board->id, 'card_id' => $card]]);
});

it('refuses comments from viewers and outsiders', function () {
    $board = Board::factory()->private()->create();
    $viewer = addToBoard($board, 'viewer');
    $card = (string) Str::uuid();
    projectCard($board, $card);

    $this->postJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", ['body' => 'hi'], bearer($viewer))->assertForbidden();
    $this->postJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", ['body' => 'hi'], bearer(User::factory()->create()))->assertNotFound();
    // Viewers can still read.
    $this->getJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", bearer($viewer))->assertOk();
});

it('refuses cards from another board', function () {
    $board = Board::factory()->create();
    $other = Board::factory()->for($board->workspace)->create();
    $card = (string) Str::uuid();
    projectCard($other, $card);

    $this->postJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", ['body' => 'hi'], bearer($board->workspace->owner))->assertNotFound();
    $this->getJson("/api/v1/boards/{$board->id}/cards/not-a-uuid/comments", bearer($board->workspace->owner))->assertNotFound();
});

it('validates comment bodies', function () {
    $board = Board::factory()->create();
    $card = (string) Str::uuid();
    projectCard($board, $card);
    $headers = bearer($board->workspace->owner);

    $this->postJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", ['body' => str_repeat('a', 5001)], $headers)->assertUnprocessable();
    $this->postJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", ['body' => '   '], $headers)->assertUnprocessable();
});

it('lets authors and board admins delete comments, nobody else', function () {
    $board = Board::factory()->create();
    $card = (string) Str::uuid();
    projectCard($board, $card);
    $author = addToWorkspace($board->workspace);
    $other = addToWorkspace($board->workspace);
    $comment = Comment::create(['board_id' => $board->id, 'card_id' => $card, 'user_id' => $author->id, 'body' => 'mine']);

    $this->deleteJson("/api/v1/boards/{$board->id}/comments/{$comment->id}", [], bearer($other))->assertForbidden();
    $this->deleteJson("/api/v1/boards/{$board->id}/comments/{$comment->id}", [], bearer($author))->assertNoContent();

    $second = Comment::create(['board_id' => $board->id, 'card_id' => $card, 'user_id' => $author->id, 'body' => 'again']);
    $this->deleteJson("/api/v1/boards/{$board->id}/comments/{$second->id}", [], bearer($board->workspace->owner))->assertNoContent();
});

it('cannot delete a comment through a different board', function () {
    $board = Board::factory()->create();
    $mine = Board::factory()->create();
    $card = (string) Str::uuid();
    $comment = Comment::create(['board_id' => $board->id, 'card_id' => $card, 'user_id' => $board->created_by, 'body' => 'x']);

    $this->deleteJson("/api/v1/boards/{$mine->id}/comments/{$comment->id}", [], bearer($mine->workspace->owner))->assertNotFound();
    expect(Comment::count())->toBe(1);
});

it('rate limits comments per user', function () {
    $board = Board::factory()->create();
    $card = (string) Str::uuid();
    projectCard($board, $card);
    $headers = bearer($board->workspace->owner);

    foreach (range(1, 20) as $i) {
        $this->postJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", ['body' => "c{$i}"], $headers)->assertCreated();
    }
    $this->postJson("/api/v1/boards/{$board->id}/cards/{$card}/comments", ['body' => 'spam'], $headers)->assertTooManyRequests();
});

it('pages the activity log newest first', function () {
    $board = Board::factory()->create();
    foreach (range(1, 55) as $i) {
        Activity::create(['board_id' => $board->id, 'user_id' => $board->created_by, 'type' => 'card.created', 'subject_id' => null, 'data' => ['n' => $i]]);
    }
    $headers = bearer($board->workspace->owner);

    $first = $this->getJson("/api/v1/boards/{$board->id}/activity", $headers)->assertOk();
    expect($first->json('data'))->toHaveCount(50)
        ->and($first->json('data.0.data.n'))->toBe(55);

    $second = $this->getJson("/api/v1/boards/{$board->id}/activity?before={$first->json('next_before')}", $headers);
    expect($second->json('data'))->toHaveCount(5)->and($second->json('next_before'))->toBeNull();
});
