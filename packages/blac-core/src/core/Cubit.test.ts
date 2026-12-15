import { describe, it, expect, beforeEach, vi } from 'vite-plus/test';
import { blacTestSetup, flush } from '@blac/core/testing';
import { Cubit } from './Cubit';
import { StateContainer } from './StateContainer';

// ============ Test Implementations ============

class CounterCubit extends Cubit<{ count: number }> {
  constructor() {
    super({ count: 0 });
  }

  increment = (): void => {
    this.emit({ count: this.state.count + 1 });
  };

  decrement = (): void => {
    this.emit({ count: this.state.count - 1 });
  };

  reset = (): void => {
    this.emit({ count: 0 });
  };

  addAmount = (amount: number): void => {
    this.emit({ count: this.state.count + amount });
  };
}

interface TodoState {
  todos: Array<{ id: string; text: string; done: boolean }>;
  filter: 'all' | 'active' | 'completed';
  isLoading: boolean;
}

class TodoCubit extends Cubit<TodoState> {
  static keepAlive = true;
  private nextId = 0;

  constructor() {
    super({
      todos: [],
      filter: 'all',
      isLoading: false,
    });
  }

  addTodo = (text: string): void => {
    this.emit({
      ...this.state,
      todos: [
        ...this.state.todos,
        { id: `todo-${Date.now()}-${this.nextId++}`, text, done: false },
      ],
    });
  };

  toggleTodo = (id: string): void => {
    this.emit({
      ...this.state,
      todos: this.state.todos.map((todo) =>
        todo.id === id ? { ...todo, done: !todo.done } : todo,
      ),
    });
  };

  removeTodo = (id: string): void => {
    this.emit({
      ...this.state,
      todos: this.state.todos.filter((todo) => todo.id !== id),
    });
  };

  setFilter = (filter: TodoState['filter']): void => {
    this.patch({ filter });
  };

  setLoading = (isLoading: boolean): void => {
    this.patch({ isLoading });
  };

  get visibleTodos() {
    const { todos, filter } = this.state;

    switch (filter) {
      case 'active':
        return todos.filter((t) => !t.done);
      case 'completed':
        return todos.filter((t) => t.done);
      case 'all':
      default:
        return todos;
    }
  }

  get activeTodoCount() {
    return this.state.todos.filter((t) => !t.done).length;
  }
}

interface UserState {
  id: string;
  name: string;
  email: string;
  age: number;
}

class UserCubit extends Cubit<UserState> {
  constructor() {
    super({
      id: '1',
      name: 'John Doe',
      email: 'john@example.com',
      age: 30,
    });
  }

  updateName = (name: string): void => {
    this.patch({ name });
  };

  updateEmail = (email: string): void => {
    this.patch({ email });
  };

  updateMultiple = (name: string, age: number): void => {
    this.patch({ name, age });
  };

  replaceUser = (user: UserState): void => {
    this.emit(user);
  };
}

// ============ Fixtures ============

const fixture = {
  counter: () => new CounterCubit(),
  user: () => new UserCubit(),
  todo: () => new TodoCubit(),
};

// ============ Tests ============

interface FilterState {
  filters: Record<string, string>;
  page: number;
}

class FilterCubit extends Cubit<FilterState> {
  constructor() {
    super({ filters: { status: 'open', owner: 'me' }, page: 2 });
  }
}

describe('Cubit', () => {
  blacTestSetup();

  describe('Basic Functionality', () => {
    it('should extend StateContainer properly', () => {
      const cubit = fixture.user();

      expect(cubit).toBeInstanceOf(Cubit);
      expect(cubit).toBeInstanceOf(StateContainer);
      expect(cubit.state).toEqual({
        id: '1',
        name: 'John Doe',
        email: 'john@example.com',
        age: 30,
      });
    });

    describe('patch()', () => {
      it('merges nested settings and replaces rows with complete elements', () => {
        class Table extends Cubit<{
          settings: { name: string; enabled: boolean };
          rows: { id: number; label: string }[];
        }> {}
        const cubit = new Table({
          settings: { name: 'table', enabled: false },
          rows: [],
        });
        const rows = [{ id: 1, label: 'first' }] as const;
        cubit.patch({ settings: { enabled: true }, rows });
        expect(cubit.state).toEqual({
          settings: { name: 'table', enabled: true },
          rows,
        });
        // @ts-expect-error Array elements must be complete replacements.
        cubit.patch({ rows: [{ id: 1 }] });
      });

      it('should merge partial state for object types', async () => {
        const cubit = fixture.user();
        const listener = vi.fn();
        cubit.subscribe(() => listener(cubit.state));

        cubit.updateName('Jane Doe');
        await flush();

        expect(cubit.state.name).toBe('Jane Doe');
        expect(cubit.state.email).toBe('john@example.com');
        expect(cubit.state.age).toBe(30);
        expect(listener).toHaveBeenCalledWith({
          id: '1',
          name: 'Jane Doe',
          email: 'john@example.com',
          age: 30,
        });
      });

      it('should update multiple fields at once', () => {
        const cubit = fixture.user();

        cubit.updateMultiple('Alice', 25);

        expect(cubit.state.name).toBe('Alice');
        expect(cubit.state.age).toBe(25);
        expect(cubit.state.id).toBe('1');
        expect(cubit.state.email).toBe('john@example.com');
      });

      it('should maintain this binding (arrow function)', () => {
        const cubit = fixture.user();

        const updateName = cubit.updateName;
        updateName('Bob');

        expect(cubit.state.name).toBe('Bob');
      });

      it('should notify listeners on patch', async () => {
        const cubit = fixture.user();
        const listener = vi.fn();
        cubit.subscribe(() => listener(cubit.state));

        cubit.updateEmail('newemail@example.com');
        await flush();

        expect(listener).toHaveBeenCalledOnce();
        expect(listener).toHaveBeenCalledWith(
          expect.objectContaining({ email: 'newemail@example.com' }),
        );
      });

      describe("{ merge: 'shallow' }", () => {
        it('replaces a nested object that a deep patch would merge into', () => {
          const deep = new FilterCubit();
          deep.patch({ filters: {} });
          expect(deep.state.filters).toEqual({ status: 'open', owner: 'me' });

          const shallow = new FilterCubit();
          shallow.patch({ filters: {}, page: 0 }, { merge: 'shallow' });
          expect(shallow.state).toEqual({ filters: {}, page: 0 });
        });

        it('drops a removed record key', () => {
          const cubit = new FilterCubit();
          const { owner: _owner, ...rest } = cubit.state.filters;

          cubit.patch({ filters: rest }, { merge: 'shallow' });

          expect(cubit.state.filters).toEqual({ status: 'open' });
        });

        it('does not notify when every given key is unchanged', async () => {
          const cubit = new FilterCubit();
          const listener = vi.fn();
          cubit.subscribe(listener);

          cubit.patch(
            { filters: cubit.state.filters, page: 2 },
            { merge: 'shallow' },
          );
          await flush();

          expect(listener).not.toHaveBeenCalled();
        });

        it('requires complete values for the keys it names', () => {
          class SettingsCubit extends Cubit<{
            settings: { theme: string; size: number };
          }> {
            constructor() {
              super({ settings: { theme: 'dark', size: 1 } });
            }
          }
          const cubit = new SettingsCubit();

          cubit.patch({ settings: { theme: 'light' } });
          // @ts-expect-error a shallow patch would drop `size`
          cubit.patch({ settings: { theme: 'light' } }, { merge: 'shallow' });
        });

        it('throws for array state', () => {
          class ListCubit extends Cubit<number[]> {
            constructor() {
              super([1]);
            }
          }
          expect(() =>
            new ListCubit().patch([2], { merge: 'shallow' }),
          ).toThrow(TypeError);
        });
      });

      it('should work alongside emit method', async () => {
        const cubit = fixture.user();
        const listener = vi.fn();
        cubit.subscribe(() => listener(cubit.state));

        cubit.updateName('First Update');
        await flush();
        expect(listener).toHaveBeenCalledTimes(1);

        cubit.replaceUser({
          id: '2',
          name: 'Replaced',
          email: 'new@example.com',
          age: 40,
        });
        await flush();
        expect(listener).toHaveBeenCalledTimes(2);
        expect(cubit.state.id).toBe('2');
      });
    });
  });

  describe('CounterCubit Example', () => {
    it('should initialize with zero', () => {
      expect(fixture.counter().state).toEqual({ count: 0 });
    });

    it('should increment correctly', async () => {
      const counter = fixture.counter();
      const listener = vi.fn();
      counter.subscribe(() => listener(counter.state));

      counter.increment();
      await flush();

      expect(counter.state).toEqual({ count: 1 });
      expect(listener).toHaveBeenCalledWith({ count: 1 });
    });

    it('should decrement correctly', () => {
      const counter = fixture.counter();

      counter.increment();
      counter.increment();
      counter.decrement();

      expect(counter.state).toEqual({ count: 1 });
    });

    it('should reset to zero', () => {
      const counter = fixture.counter();

      counter.increment();
      counter.increment();
      counter.increment();
      counter.reset();

      expect(counter.state).toEqual({ count: 0 });
    });

    it('should add custom amount', () => {
      const counter = fixture.counter();

      counter.addAmount(5);
      expect(counter.state).toEqual({ count: 5 });

      counter.addAmount(10);
      expect(counter.state).toEqual({ count: 15 });

      counter.addAmount(-3);
      expect(counter.state).toEqual({ count: 12 });
    });

    it('should handle rapid operations', () => {
      const counter = fixture.counter();

      for (let i = 0; i < 100; i++) {
        counter.increment();
      }
      expect(counter.state).toEqual({ count: 100 });

      for (let i = 0; i < 50; i++) {
        counter.decrement();
      }
      expect(counter.state).toEqual({ count: 50 });
    });

    it('should maintain this binding for arrow functions', () => {
      const counter = fixture.counter();

      const increment = counter.increment;
      const addAmount = counter.addAmount;

      increment();
      expect(counter.state).toEqual({ count: 1 });

      addAmount(9);
      expect(counter.state).toEqual({ count: 10 });
    });
  });

  describe('TodoCubit Example', () => {
    let todoCubit: TodoCubit;

    beforeEach(() => {
      todoCubit = fixture.todo();
    });

    describe('Basic Todo Operations', () => {
      it('should initialize with empty todos', () => {
        expect(todoCubit.state.todos).toEqual([]);
        expect(todoCubit.state.filter).toBe('all');
        expect(todoCubit.state.isLoading).toBe(false);
      });

      it('should add todo with unique ID', () => {
        todoCubit.addTodo('First todo');
        todoCubit.addTodo('Second todo');

        expect(todoCubit.state.todos.length).toBe(2);
        expect(todoCubit.state.todos[0].text).toBe('First todo');
        expect(todoCubit.state.todos[1].text).toBe('Second todo');

        const ids = todoCubit.state.todos.map((t) => t.id);
        expect(new Set(ids).size).toBe(2);
      });

      it('should add todo with done: false', () => {
        todoCubit.addTodo('New todo');

        expect(todoCubit.state.todos[0].done).toBe(false);
      });

      it('should toggle todo status', () => {
        todoCubit.addTodo('Toggle me');
        const todoId = todoCubit.state.todos[0].id;

        expect(todoCubit.state.todos[0].done).toBe(false);

        todoCubit.toggleTodo(todoId);
        expect(todoCubit.state.todos[0].done).toBe(true);

        todoCubit.toggleTodo(todoId);
        expect(todoCubit.state.todos[0].done).toBe(false);
      });

      it('should only toggle the correct todo', () => {
        todoCubit.addTodo('First');
        todoCubit.addTodo('Second');
        todoCubit.addTodo('Third');

        const secondId = todoCubit.state.todos[1].id;
        todoCubit.toggleTodo(secondId);

        expect(todoCubit.state.todos[0].done).toBe(false);
        expect(todoCubit.state.todos[1].done).toBe(true);
        expect(todoCubit.state.todos[2].done).toBe(false);
      });

      it('should remove todo correctly', () => {
        todoCubit.addTodo('First');
        todoCubit.addTodo('Second');
        todoCubit.addTodo('Third');

        const secondId = todoCubit.state.todos[1].id;
        todoCubit.removeTodo(secondId);

        expect(todoCubit.state.todos.length).toBe(2);
        expect(todoCubit.state.todos[0].text).toBe('First');
        expect(todoCubit.state.todos[1].text).toBe('Third');
      });

      it('should handle removing non-existent todo', () => {
        todoCubit.addTodo('First');

        todoCubit.removeTodo('non-existent-id');

        expect(todoCubit.state.todos.length).toBe(1);
      });
    });

    describe('Filter Operations', () => {
      it('should set filter using patch', () => {
        const listener = vi.fn();
        todoCubit.subscribe(() => listener(todoCubit.state));

        todoCubit.setFilter('active');

        expect(todoCubit.state.filter).toBe('active');
        expect(todoCubit.state.todos).toEqual([]);
        expect(todoCubit.state.isLoading).toBe(false);
      });

      it('should update filter multiple times', () => {
        todoCubit.setFilter('active');
        expect(todoCubit.state.filter).toBe('active');

        todoCubit.setFilter('completed');
        expect(todoCubit.state.filter).toBe('completed');

        todoCubit.setFilter('all');
        expect(todoCubit.state.filter).toBe('all');
      });
    });

    describe('Loading State', () => {
      it('should set loading using patch', () => {
        todoCubit.setLoading(true);

        expect(todoCubit.state.isLoading).toBe(true);
        expect(todoCubit.state.todos).toEqual([]);
        expect(todoCubit.state.filter).toBe('all');
      });

      it('should toggle loading state', () => {
        todoCubit.setLoading(true);
        expect(todoCubit.state.isLoading).toBe(true);

        todoCubit.setLoading(false);
        expect(todoCubit.state.isLoading).toBe(false);
      });
    });

    describe('Computed Properties', () => {
      beforeEach(() => {
        todoCubit.addTodo('Todo 1');
        todoCubit.addTodo('Todo 2');
        todoCubit.addTodo('Todo 3');

        const secondId = todoCubit.state.todos[1].id;
        todoCubit.toggleTodo(secondId);
      });

      describe('visibleTodos', () => {
        it('should return all todos when filter is "all"', () => {
          todoCubit.setFilter('all');

          expect(todoCubit.visibleTodos.length).toBe(3);
        });

        it('should return only active todos when filter is "active"', () => {
          todoCubit.setFilter('active');

          const visible = todoCubit.visibleTodos;
          expect(visible.length).toBe(2);
          expect(visible.every((t) => !t.done)).toBe(true);
        });

        it('should return only completed todos when filter is "completed"', () => {
          todoCubit.setFilter('completed');

          const visible = todoCubit.visibleTodos;
          expect(visible.length).toBe(1);
          expect(visible.every((t) => t.done)).toBe(true);
        });

        it('should update when todos change', () => {
          todoCubit.setFilter('active');
          expect(todoCubit.visibleTodos.length).toBe(2);

          todoCubit.state.todos.forEach((todo) => {
            if (!todo.done) todoCubit.toggleTodo(todo.id);
          });

          expect(todoCubit.visibleTodos.length).toBe(0);
        });
      });

      describe('activeTodoCount', () => {
        it('should return count of active todos', () => {
          expect(todoCubit.activeTodoCount).toBe(2);
        });

        it('should update when todo status changes', () => {
          expect(todoCubit.activeTodoCount).toBe(2);

          const firstId = todoCubit.state.todos[0].id;
          todoCubit.toggleTodo(firstId);
          expect(todoCubit.activeTodoCount).toBe(1);

          todoCubit.toggleTodo(firstId);
          expect(todoCubit.activeTodoCount).toBe(2);
        });

        it('should be zero when all todos are completed', () => {
          todoCubit.state.todos.forEach((todo) => {
            if (!todo.done) todoCubit.toggleTodo(todo.id);
          });

          expect(todoCubit.activeTodoCount).toBe(0);
        });

        it('should be zero when no todos exist', () => {
          todoCubit.state.todos.forEach((todo) => {
            todoCubit.removeTodo(todo.id);
          });

          expect(todoCubit.activeTodoCount).toBe(0);
        });
      });
    });

    describe('Integration Scenarios', () => {
      it('should handle complete workflow', async () => {
        const listener = vi.fn();
        todoCubit.subscribe(() => listener(todoCubit.state));
        let callCount = 0;

        // Per-flush coalescing: each operation is awaited so it lands in
        // its own microtask, producing one listener call apiece.
        todoCubit.addTodo('Buy groceries');
        await flush();
        callCount++;
        todoCubit.addTodo('Write tests');
        await flush();
        callCount++;
        todoCubit.addTodo('Deploy app');
        await flush();
        callCount++;

        expect(listener).toHaveBeenCalledTimes(callCount);
        expect(todoCubit.state.todos.length).toBe(3);
        expect(todoCubit.activeTodoCount).toBe(3);

        const firstId = todoCubit.state.todos[0].id;
        todoCubit.toggleTodo(firstId);
        await flush();
        callCount++;

        expect(listener).toHaveBeenCalledTimes(callCount);
        expect(todoCubit.activeTodoCount).toBe(2);

        todoCubit.setFilter('active');
        await flush();
        callCount++;
        expect(todoCubit.visibleTodos.length).toBe(2);

        todoCubit.setFilter('completed');
        await flush();
        callCount++;
        expect(todoCubit.visibleTodos.length).toBe(1);

        todoCubit.removeTodo(firstId);
        await flush();
        callCount++;

        expect(todoCubit.state.todos.length).toBe(2);
        expect(todoCubit.activeTodoCount).toBe(2);
        expect(listener).toHaveBeenCalledTimes(callCount);
      });

      it('should maintain state consistency across operations', () => {
        for (let i = 0; i < 10; i++) {
          todoCubit.addTodo(`Todo ${i}`);
        }

        [0, 2, 4, 6, 8].forEach((index) => {
          const id = todoCubit.state.todos[index].id;
          todoCubit.toggleTodo(id);
        });

        expect(todoCubit.activeTodoCount).toBe(5);
        expect(todoCubit.state.todos.length).toBe(10);

        todoCubit.setFilter('completed');
        expect(todoCubit.visibleTodos.length).toBe(5);

        todoCubit.setFilter('active');
        expect(todoCubit.visibleTodos.length).toBe(5);

        const completedIds = todoCubit.state.todos
          .filter((t) => t.done)
          .map((t) => t.id);
        completedIds.forEach((id) => todoCubit.removeTodo(id));

        expect(todoCubit.state.todos.length).toBe(5);
        expect(todoCubit.activeTodoCount).toBe(5);
      });
    });

    describe('keepAlive Configuration', () => {
      it('should have static keepAlive enabled', () => {
        expect(TodoCubit.keepAlive).toBe(true);
      });
    });
  });

  describe('Edge Cases', () => {
    it('should handle patching with empty object', () => {
      const cubit = fixture.user();
      const originalState = { ...cubit.state };

      cubit.patch({});

      expect(cubit.state).toEqual(originalState);
    });

    it('should handle state after disposal', () => {
      const cubit = fixture.user();
      const before = cubit.state;

      cubit.dispose();
      cubit.updateName('Test');

      expect(cubit.state).toBe(before);
    });

    it('should work with null values in object state', () => {
      interface NullableState {
        value: string | null;
        count: number;
      }

      class NullableCubit extends Cubit<NullableState> {
        constructor() {
          super({ value: 'initial', count: 0 });
        }

        setNull(): void {
          this.patch({ value: null });
        }
      }

      const cubit = new NullableCubit();
      cubit.setNull();

      expect(cubit.state.value).toBeNull();
      expect(cubit.state.count).toBe(0);
    });
  });
});
