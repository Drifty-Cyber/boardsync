<?php

namespace Database\Factories;

use App\Models\Board;
use App\Models\Workspace;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Board>
 */
class BoardFactory extends Factory
{
    public function definition(): array
    {
        return [
            'workspace_id' => Workspace::factory(),
            'name' => fake()->words(2, true),
            'visibility' => Board::VISIBILITY_WORKSPACE,
            'created_by' => fn (array $attrs) => Workspace::find($attrs['workspace_id'])->owner_id,
        ];
    }

    public function private(): static
    {
        return $this->state(['visibility' => Board::VISIBILITY_PRIVATE]);
    }
}
