<?php

namespace App\Models;

use App\Enums\BoardRole;
use App\Enums\WorkspaceRole;
use Database\Factories\BoardFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;

#[Fillable(['workspace_id', 'name', 'visibility', 'created_by', 'archived_at'])]
class Board extends Model
{
    /** @use HasFactory<BoardFactory> */
    use HasFactory, HasUuids;

    public const VISIBILITY_WORKSPACE = 'workspace';

    public const VISIBILITY_PRIVATE = 'private';

    /** @var array<int, BoardRole|null> per-request cache of effective roles, keyed by user id */
    private array $roleCache = [];

    protected function casts(): array
    {
        return ['archived_at' => 'datetime'];
    }

    /**
     * @return BelongsTo<Workspace, $this>
     */
    public function workspace(): BelongsTo
    {
        return $this->belongsTo(Workspace::class);
    }

    /**
     * @return BelongsToMany<User, $this>
     */
    public function members(): BelongsToMany
    {
        return $this->belongsToMany(User::class, 'board_members')
            ->withPivot('role')
            ->withTimestamps();
    }

    /**
     * The one place the access rule lives (PLAN.md, "Effective board role"):
     * workspace owners and admins administer every board; an explicit board
     * membership grants its role; workspace members edit workspace-visible
     * boards; everyone else has no access. The highest applicable role wins.
     */
    public function roleFor(User $user): ?BoardRole
    {
        if (array_key_exists($user->id, $this->roleCache)) {
            return $this->roleCache[$user->id];
        }

        $workspaceRole = $this->workspace->roleOf($user);
        $explicit = $this->members()->whereKey($user->id)->value('board_members.role');

        $fromWorkspace = match (true) {
            $workspaceRole === null => null,
            $workspaceRole->canManage() => BoardRole::Admin,
            $workspaceRole === WorkspaceRole::Member && $this->visibility === self::VISIBILITY_WORKSPACE => BoardRole::Editor,
            default => null,
        };

        // Board memberships only count while the user is still in the workspace.
        $fromBoard = $workspaceRole !== null && $explicit !== null ? BoardRole::from($explicit) : null;

        return $this->roleCache[$user->id] = BoardRole::highest($fromWorkspace, $fromBoard);
    }

    public function forgetRoles(): void
    {
        $this->roleCache = [];
    }
}
