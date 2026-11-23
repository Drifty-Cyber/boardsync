<?php

namespace App\Policies;

use App\Enums\WorkspaceRole;
use App\Models\User;
use App\Models\Workspace;
use Illuminate\Auth\Access\Response;

/**
 * Outsiders get 404 for everything, so ids cannot be probed; members get 403
 * when their role is not enough.
 */
class WorkspacePolicy
{
    public function view(User $user, Workspace $workspace): Response
    {
        return $this->decide($workspace->roleOf($user), fn () => true);
    }

    public function update(User $user, Workspace $workspace): Response
    {
        return $this->decide($workspace->roleOf($user), fn (WorkspaceRole $r) => $r->canManage());
    }

    public function delete(User $user, Workspace $workspace): Response
    {
        return $this->decide($workspace->roleOf($user), fn (WorkspaceRole $r) => $r === WorkspaceRole::Owner);
    }

    public function manageMembers(User $user, Workspace $workspace): Response
    {
        return $this->decide($workspace->roleOf($user), fn (WorkspaceRole $r) => $r->canManage());
    }

    public function createBoard(User $user, Workspace $workspace): Response
    {
        return $this->decide($workspace->roleOf($user), fn () => true);
    }

    /**
     * @param  callable(WorkspaceRole): bool  $allowed
     */
    private function decide(?WorkspaceRole $role, callable $allowed): Response
    {
        if ($role === null) {
            return Response::denyAsNotFound();
        }

        return $allowed($role) ? Response::allow() : Response::deny();
    }
}
