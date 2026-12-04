
'use client';

import React, { useEffect, useState } from 'react';
import {
  Users,
  UserPlus,
  Search,
  Edit,
  Trash2,
  RefreshCw,
  X,
  CheckCircle,
  Clock,
  XCircle,
} from 'lucide-react';

interface Staff {
  id: string;
  fullName: string;
  email: string;
  role: string;
  phone: string;
  assignedClassId: string;
  assignedClassIds?: string[];
  status: string;
  createdAt?: string;
}

interface SchoolClass {
  id: string;
  name: string;
}

interface StaffManagementProps {
  currentUser: {
    id: string;
    role: string;
  };
}

const emptyForm = {
  fullName: '',
  email: '',
  password: '',
  phone: '',
  role: 'class_teacher',
  assignedClassIds: [] as string[],
};

export default function StaffManagement({
  currentUser,
}: StaffManagementProps) {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const isAdmin = currentUser?.role === 'school_admin';

  const loadStaff = async () => {
    setLoading(true);
    setError('');

    try {
      const response = await fetch('/api/users');
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Unable to load staff accounts.');
      }

      setStaff(data.users || []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load staff.'
      );
    } finally {
      setLoading(false);
    }
  };

  const loadClasses = async () => {
    try {
      const response = await fetch('/api/classes');
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Unable to load classes.');
      }

      const classList = data.classes || data || [];
      setClasses(Array.isArray(classList) ? classList : []);
    } catch (err) {
      console.error('Load classes error:', err);
      setError('Unable to load classes. Please refresh and try again.');
    }
  };

  useEffect(() => {
    if (isAdmin) {
      loadStaff();
      loadClasses();
    } else {
      setLoading(false);
    }
  }, [isAdmin]);

  const openCreateForm = () => {
    setEditingId(null);
    setForm(emptyForm);
    setError('');
    setMessage('');
    setShowForm(true);
  };

  const openEditForm = (person: Staff) => {
    setEditingId(person.id);

    const existingClassIds =
      person.assignedClassIds?.length
        ? person.assignedClassIds
        : person.assignedClassId
          ? [person.assignedClassId]
          : [];

    setForm({
      fullName: person.fullName,
      email: person.email,
      password: '',
      phone: person.phone || '',
      role: person.role,
      assignedClassIds: existingClassIds,
    });

    setError('');
    setMessage('');
    setShowForm(true);
  };

  const toggleClass = (classId: string) => {
    setForm((previous) => {
      const alreadySelected =
        previous.assignedClassIds.includes(classId);

      return {
        ...previous,
        assignedClassIds: alreadySelected
          ? previous.assignedClassIds.filter((id) => id !== classId)
          : [...previous.assignedClassIds, classId],
      };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setMessage('');

    try {
      if (
        form.role === 'class_teacher' &&
        form.assignedClassIds.length === 0
      ) {
        throw new Error('Please select at least one class for this teacher.');
      }

      const payload: any = {
        fullName: form.fullName,
        email: form.email,
        phone: form.phone,
        role: form.role,
        assignedClassIds: form.assignedClassIds,
      };

      let response: Response;

      if (editingId) {
        payload.id = editingId;

        if (form.password) {
          payload.password = form.password;
        }

        response = await fetch('/api/users', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        payload.password = form.password;

        response = await fetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Unable to save staff account.');
      }

      setMessage(data.message || 'Staff account saved successfully.');
      setShowForm(false);
      setForm(emptyForm);
      await loadStaff();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save staff account.'
      );
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (person: Staff, status: string) => {
    const action = status === 'active' ? 'reactivate' : 'deactivate';

    if (!window.confirm(
      `Are you sure you want to ${action} ${person.fullName}'s account?`
    )) {
      return;
    }

    setError('');
    setMessage('');

    try {
      const response = await fetch('/api/users', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: person.id,
          status,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Unable to update account status.');
      }

      setMessage(data.message || 'Account status updated.');
      await loadStaff();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update account.'
      );
    }
  };

  const deactivateStaff = async (person: Staff) => {
    if (!window.confirm(
      `Deactivate ${person.fullName}'s account? Their previous student results will be preserved.`
    )) {
      return;
    }

    setError('');
    setMessage('');

    try {
      const response = await fetch('/api/users', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: person.id }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Unable to deactivate account.');
      }

      setMessage(data.message || 'Account deactivated successfully.');
      await loadStaff();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to deactivate account.'
      );
    }
  };

  const getAssignedClassNames = (person: Staff) => {
    const ids =
      person.assignedClassIds?.length
        ? person.assignedClassIds
        : person.assignedClassId
          ? [person.assignedClassId]
          : [];

    return ids
      .map((id) => classes.find((item) => item.id === id)?.name)
      .filter(Boolean)
      .join(', ') || 'No class assigned';
  };

  const filteredStaff = staff.filter((person) => {
    const matchesSearch =
      person.fullName.toLowerCase().includes(search.toLowerCase()) ||
      person.email.toLowerCase().includes(search.toLowerCase());

    const matchesStatus =
      statusFilter === 'all' || person.status === statusFilter;

    return matchesSearch && matchesStatus;
  });

  if (!isAdmin) {
    return (
      <div className="p-6 text-center text-rose-600">
        You are not authorized to manage staff accounts.
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">
            Staff Management
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Manage registered teachers and staff accounts.
          </p>
        </div>

        <button
          onClick={openCreateForm}
          className="flex items-center justify-center gap-2 px-4 py-2.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700"
        >
          <UserPlus size={18} />
          Add Staff
        </button>
      </div>

      {message && (
        <div className="p-3 rounded-lg bg-emerald-50 text-emerald-700 text-sm">
          {message}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-lg bg-rose-50 text-rose-700 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border rounded-xl p-4">
          <Users className="text-indigo-600 mb-2" />
          <p className="text-sm text-slate-500">Total Staff</p>
          <h2 className="text-2xl font-bold">{staff.length}</h2>
        </div>

        <div className="bg-white border rounded-xl p-4">
          <CheckCircle className="text-emerald-600 mb-2" />
          <p className="text-sm text-slate-500">Active Staff</p>
          <h2 className="text-2xl font-bold">
            {staff.filter((person) => person.status === 'active').length}
          </h2>
        </div>

        <div className="bg-white border rounded-xl p-4">
          <Clock className="text-amber-600 mb-2" />
          <p className="text-sm text-slate-500">Pending Approval</p>
          <h2 className="text-2xl font-bold">
            {staff.filter((person) => person.status === 'pending').length}
          </h2>
        </div>
      </div>

      <div className="bg-white border rounded-xl p-4">
        <div className="flex flex-col sm:flex-row gap-3 mb-4">
          <div className="relative flex-1">
            <Search
              size={18}
              className="absolute left-3 top-3 text-slate-400"
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search staff by name or email..."
              className="w-full pl-10 pr-3 py-2.5 border rounded-lg text-sm"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="border rounded-lg px-3 py-2.5 text-sm"
          >
            <option value="all">All Accounts</option>
            <option value="active">Active</option>
            <option value="pending">Pending</option>
            <option value="rejected">Rejected</option>
            <option value="inactive">Inactive</option>
          </select>

          <button
            onClick={loadStaff}
            className="border rounded-lg px-4 py-2.5 flex items-center justify-center gap-2 text-sm"
          >
            <RefreshCw size={16} />
            Refresh
          </button>
        </div>

        {loading ? (
          <p className="text-center py-10 text-slate-500">
            Loading staff accounts...
          </p>
        ) : filteredStaff.length === 0 ? (
          <p className="text-center py-10 text-slate-500">
            No staff accounts found.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left border-b bg-slate-50">
                  <th className="p-3">Staff Name</th>
                  <th className="p-3">Email</th>
                  <th className="p-3">Role</th>
                  <th className="p-3">Assigned Classes</th>
                  <th className="p-3">Phone</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Actions</th>
                </tr>
              </thead>

              <tbody>
                {filteredStaff.map((person) => (
                  <tr key={person.id} className="border-b hover:bg-slate-50">
                    <td className="p-3 font-medium text-slate-800">
                      {person.fullName}
                    </td>
                    <td className="p-3">{person.email || '—'}</td>
                    <td className="p-3 capitalize">
                      {person.role.replaceAll('_', ' ')}
                    </td>
                    <td className="p-3">
                      {getAssignedClassNames(person)}
                    </td>
                    <td className="p-3">{person.phone || '—'}</td>
                    <td className="p-3">
                      <span className={`inline-flex px-2 py-1 rounded-full text-xs ${
                        person.status === 'active'
                          ? 'bg-emerald-100 text-emerald-700'
                          : person.status === 'pending'
                          ? 'bg-amber-100 text-amber-700'
                          : person.status === 'rejected'
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-slate-100 text-slate-600'
                      }`}>
                        {person.status}
                      </span>
                    </td>
                    <td className="p-3">
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => openEditForm(person)}
                          title="Edit staff"
                          className="p-2 text-indigo-600 hover:bg-indigo-50 rounded"
                        >
                          <Edit size={16} />
                        </button>

                        {person.status === 'active' ? (
                          <button
                            onClick={() => deactivateStaff(person)}
                            title="Deactivate staff"
                            className="p-2 text-rose-600 hover:bg-rose-50 rounded"
                          >
                            <Trash2 size={16} />
                          </button>
                        ) : person.status === 'inactive' ? (
                          <button
                            onClick={() => changeStatus(person, 'active')}
                            title="Reactivate staff"
                            className="p-2 text-emerald-600 hover:bg-emerald-50 rounded"
                          >
                            <CheckCircle size={16} />
                          </button>
                        ) : person.status === 'pending' ? (
                          <>
                            <button
                              onClick={() => changeStatus(person, 'active')}
                              title="Approve registration"
                              className="p-2 text-emerald-600 hover:bg-emerald-50 rounded"
                            >
                              <CheckCircle size={16} />
                            </button>
                            <button
                              onClick={() => changeStatus(person, 'rejected')}
                              title="Reject registration"
                              className="p-2 text-rose-600 hover:bg-rose-50 rounded"
                            >
                              <XCircle size={16} />
                            </button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 my-auto">
            <div className="flex justify-between items-center mb-5">
              <h2 className="text-lg font-bold text-slate-800">
                {editingId ? 'Edit Staff Account' : 'Create Staff Account'}
              </h2>
              <button
                onClick={() => setShowForm(false)}
                className="p-2 hover:bg-slate-100 rounded"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="block text-sm mb-1">Full Name</label>
                <input
                  required
                  value={form.fullName}
                  onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                  className="w-full border rounded-lg p-2.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-sm mb-1">Email Address</label>
                <input
                  required
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full border rounded-lg p-2.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-sm mb-1">
                  {editingId ? 'New Password (optional)' : 'Password'}
                </label>
                <input
                  type="password"
                  required={!editingId}
                  minLength={8}
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  className="w-full border rounded-lg p-2.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-sm mb-1">Phone Number</label>
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="w-full border rounded-lg p-2.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-sm mb-1">Staff Role</label>
                <select
                  value={form.role}
                  onChange={(e) => setForm({
                    ...form,
                    role: e.target.value,
                    assignedClassIds:
                      e.target.value === 'class_teacher'
                        ? form.assignedClassIds
                        : form.assignedClassIds,
                  })}
                  className="w-full border rounded-lg p-2.5 text-sm"
                >
                  <option value="class_teacher">Class Teacher</option>
                  <option value="subject_teacher">Subject Teacher</option>
                  <option value="head_teacher">Head Teacher</option>
                  <option value="school_admin">School Administrator</option>
                </select>
              </div>

              <div>
                <label className="block text-sm mb-2">
                  Assigned Classes
                </label>

                <p className="text-xs text-slate-500 mb-3">
                  Select all classes this teacher is responsible for.
                </p>

                <div className="border rounded-lg p-3 max-h-48 overflow-y-auto space-y-2">
                  {classes.length === 0 ? (
                    <p className="text-sm text-slate-500">
                      No classes available.
                    </p>
                  ) : (
                    classes.map((item) => (
                      <label
                        key={item.id}
                        className="flex items-center gap-3 p-2 rounded hover:bg-slate-50 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={form.assignedClassIds.includes(item.id)}
                          onChange={() => toggleClass(item.id)}
                          className="h-4 w-4 accent-indigo-600"
                        />
                        <span className="text-sm text-slate-700">
                          {item.name}
                        </span>
                      </label>
                    ))
                  )}
                </div>

                <p className="text-xs text-indigo-700 mt-2">
                  {form.assignedClassIds.length} class(es) selected
                </p>
              </div>

              <div className="flex justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="px-4 py-2 border rounded-lg text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 bg-indigo-600 text-white rounded-lg text-sm disabled:opacity-60"
                >
                  {saving ? 'Saving...' : 'Save Staff'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
