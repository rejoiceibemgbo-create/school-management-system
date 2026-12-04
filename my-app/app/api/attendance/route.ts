
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';
const MARKS_PER_DAY = 2;

type AuthenticatedUser = {
  id: string;
  school_id: string;
  full_name: string;
  role: string;
  assigned_class_id?: string | null;
  status: string;
};

async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) {
    return { user: null, error: 'Please log in.', status: 401 };
  }

  const session = verifySessionToken(token);

  if (!session || session.schoolId !== SCHOOL_ID) {
    return {
      user: null,
      error: 'Your session is invalid or has expired.',
      status: 401,
    };
  }

  const { data, error } = await supabase
    .from('users')
    .select('id, school_id, full_name, role, status, assigned_class_id')
    .eq('id', session.userId)
    .eq('school_id', SCHOOL_ID)
    .maybeSingle();

  if (error || !data) {
    return {
      user: null,
      error: 'Your account could not be verified.',
      status: 401,
    };
  }

  const user = data as AuthenticatedUser;

  if (user.status !== 'active') {
    return {
      user: null,
      error: 'Your account is not active.',
      status: 403,
    };
  }

  const allowedRoles = [
    'super_admin',
    'school_admin',
    'head_teacher',
    'class_teacher',
  ];

  if (!allowedRoles.includes(user.role)) {
    return {
      user: null,
      error: 'You are not authorised to access attendance.',
      status: 403,
    };
  }

  return { user, error: null, status: 200 };
}

async function getTeacherAssignedClasses(user: AuthenticatedUser) {
  const { data: assignments, error } = await supabase
    .from('teacher_class_assignments')
    .select('class_id')
    .eq('school_id', SCHOOL_ID)
    .eq('teacher_id', user.id);

  if (error) throw error;

  let classIds = [
    ...new Set(
      (assignments || [])
        .map((item) => item.class_id)
        .filter(Boolean)
    ),
  ];

  // Migrate the old single-class assignment when necessary.
  if (classIds.length === 0 && user.assigned_class_id) {
    const { error: migrationError } = await supabase
      .from('teacher_class_assignments')
      .upsert(
        {
          school_id: SCHOOL_ID,
          teacher_id: user.id,
          class_id: user.assigned_class_id,
        },
        {
          onConflict: 'school_id,teacher_id,class_id',
          ignoreDuplicates: true,
        }
      );

    if (migrationError) throw migrationError;

    classIds = [user.assigned_class_id];
  }

  // Support older class assignments stored on the classes table.
  if (classIds.length === 0) {
    const { data: legacyClasses, error: legacyError } = await supabase
      .from('classes')
      .select('id')
      .eq('school_id', SCHOOL_ID)
      .eq('class_teacher_id', user.id);

    if (legacyError) throw legacyError;

    classIds = [
      ...new Set((legacyClasses || []).map((item) => item.id)),
    ];

    if (classIds.length > 0) {
      const { error: migrationError } = await supabase
        .from('teacher_class_assignments')
        .upsert(
          classIds.map((classId) => ({
            school_id: SCHOOL_ID,
            teacher_id: user.id,
            class_id: classId,
          })),
          {
            onConflict: 'school_id,teacher_id,class_id',
            ignoreDuplicates: true,
          }
        );

      if (migrationError) throw migrationError;
    }
  }

  return classIds;
}

function canAccessAllClasses(role: string) {
  return [
    'super_admin',
    'school_admin',
    'head_teacher',
  ].includes(role);
}

async function canAccessClass(
  user: AuthenticatedUser,
  classId: string,
  assignedClassIds: string[]
) {
  if (canAccessAllClasses(user.role)) {
    return true;
  }

  return (
    user.role === 'class_teacher' &&
    assignedClassIds.includes(classId)
  );
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);

    if (!auth.user) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const user = auth.user;
    const { searchParams } = new URL(request.url);

    const sessionId = searchParams.get('sessionId');
    const termId = searchParams.get('termId');
    const classId = searchParams.get('classId');

    if (!sessionId || !termId || !classId) {
      return NextResponse.json(
        { error: 'Missing parameters' },
        { status: 400 }
      );
    }

    let assignedClassIds: string[] = [];

    if (user.role === 'class_teacher') {
      assignedClassIds = await getTeacherAssignedClasses(user);

      if (assignedClassIds.length === 0) {
        return NextResponse.json(
          { error: 'No classes have been assigned to your account.' },
          { status: 403 }
        );
      }
    }

    if (
      !(await canAccessClass(user, classId, assignedClassIds))
    ) {
      return NextResponse.json(
        { error: 'You cannot access attendance for this class.' },
        { status: 403 }
      );
    }

    const { data: schoolClass, error: classError } = await supabase
      .from('classes')
      .select('id')
      .eq('id', classId)
      .eq('school_id', SCHOOL_ID)
      .maybeSingle();

    if (classError) throw classError;

    if (!schoolClass) {
      return NextResponse.json(
        { error: 'Selected class was not found.' },
        { status: 404 }
      );
    }

    const [studentsRes, recordsRes, termRes] = await Promise.all([
      supabase
        .from('students')
        .select('id, admission_number, first_name, last_name, middle_name')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .eq('status', 'active')
        .order('last_name', { ascending: true }),

      supabase
        .from('attendance_records')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .eq('session_id', sessionId)
        .eq('term_id', termId),

      supabase
        .from('academic_terms')
        .select('total_school_days')
        .eq('id', termId)
        .maybeSingle(),
    ]);

    if (studentsRes.error) throw studentsRes.error;
    if (recordsRes.error) throw recordsRes.error;
    if (termRes.error) throw termRes.error;

    const defaultDays =
      Number(termRes.data?.total_school_days) || 60;

    const data = (studentsRes.data || []).map((student) => {
      const existing = (recordsRes.data || []).find(
        (record) => record.student_id === student.id
      );

      const totalSchoolDays =
        Number(existing?.total_school_days) || defaultDays;

      const daysPresent = existing
        ? Math.min(
            totalSchoolDays,
            Math.max(0, Number(existing.days_present) || 0)
          )
        : 0;

      const daysAbsent = Math.max(
        0,
        totalSchoolDays - daysPresent
      );

      return {
        studentId: student.id,
        admissionNumber: student.admission_number,
        studentName: `${student.last_name} ${student.first_name} ${
          student.middle_name || ''
        }`.trim(),
        totalSchoolDays,
        totalMarks: totalSchoolDays * MARKS_PER_DAY,
        daysPresent,
        daysAbsent,
        marksPresent: daysPresent * MARKS_PER_DAY,
        marksAbsent: daysAbsent * MARKS_PER_DAY,
        hasRecord: !!existing,
      };
    });

    return NextResponse.json({
      attendance: data,
      defaultDays,
      termTotalDays: defaultDays,
      marksPerDay: MARKS_PER_DAY,
    });
  } catch (error) {
    console.error('Fetch attendance error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch attendance' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);

    if (!auth.user) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const user = auth.user;
    const body = await request.json();

    const {
      sessionId,
      termId,
      classId,
      termTotalDays,
      records,
    } = body;

    if (
      !sessionId ||
      !termId ||
      !classId ||
      !Array.isArray(records) ||
      records.length === 0
    ) {
      return NextResponse.json(
        { error: 'Missing required parameters or attendance records.' },
        { status: 400 }
      );
    }

    let assignedClassIds: string[] = [];

    if (user.role === 'class_teacher') {
      assignedClassIds = await getTeacherAssignedClasses(user);

      if (assignedClassIds.length === 0) {
        return NextResponse.json(
          { error: 'No classes have been assigned to your account.' },
          { status: 403 }
        );
      }
    }

    if (
      !(await canAccessClass(user, classId, assignedClassIds))
    ) {
      return NextResponse.json(
        { error: 'You cannot save attendance for this class.' },
        { status: 403 }
      );
    }

    const { data: schoolClass, error: classError } = await supabase
      .from('classes')
      .select('id')
      .eq('id', classId)
      .eq('school_id', SCHOOL_ID)
      .maybeSingle();

    if (classError) throw classError;

    if (!schoolClass) {
      return NextResponse.json(
        { error: 'Selected class was not found.' },
        { status: 404 }
      );
    }

    const { data: term, error: termError } = await supabase
      .from('academic_terms')
      .select('is_locked, total_school_days')
      .eq('id', termId)
      .maybeSingle();

    if (termError) throw termError;

    if (!term) {
      return NextResponse.json(
        { error: 'The selected academic term was not found.' },
        { status: 404 }
      );
    }

    if (term.is_locked) {
      return NextResponse.json(
        {
          error: 'This term is locked. Attendance cannot be modified.',
        },
        { status: 403 }
      );
    }

    const studentIds = records.map((item: any) => item.studentId);

    if (
      studentIds.some(
        (id: unknown) => typeof id !== 'string' || !id
      ) ||
      new Set(studentIds).size !== studentIds.length
    ) {
      return NextResponse.json(
        { error: 'Attendance contains an invalid or duplicate student.' },
        { status: 400 }
      );
    }

    // Confirm that every student belongs to the selected class.
    const { data: validStudents, error: studentError } = await supabase
      .from('students')
      .select('id')
      .eq('school_id', SCHOOL_ID)
      .eq('class_id', classId)
      .eq('status', 'active')
      .in('id', studentIds);

    if (studentError) throw studentError;

    if (!validStudents || validStudents.length !== studentIds.length) {
      return NextResponse.json(
        { error: 'One or more students do not belong to this class.' },
        { status: 403 }
      );
    }

    const requestedDays = Number(termTotalDays);

    const validTermDays =
      termTotalDays !== undefined &&
      Number.isInteger(requestedDays) &&
      requestedDays >= 1 &&
      requestedDays <= 365;

    if (validTermDays) {
      const { error: updateError } = await supabase
        .from('academic_terms')
        .update({
          total_school_days: requestedDays,
        })
        .eq('id', termId);

      if (updateError) throw updateError;
    }

    const attendanceRows = [];

    for (const item of records) {
      const totalSchoolDays = Math.max(
        1,
        Math.min(
          365,
          Number(item.totalSchoolDays ?? (
            validTermDays ? requestedDays : term.total_school_days
          )) || 60
        )
      );

      // Accept the editable number of days present.
      // Older clients may send marksPresent, which previously represented days.
      const enteredDays = Number(
        item.daysPresent ?? item.marksPresent ?? 0
      );

      if (
        !Number.isFinite(enteredDays) ||
        enteredDays < 0 ||
        enteredDays > totalSchoolDays
      ) {
        return NextResponse.json(
          {
            error: 'Days present must be between zero and the total school days.',
          },
          { status: 400 }
        );
      }

      const daysPresent = Math.floor(enteredDays);
      const daysAbsent = totalSchoolDays - daysPresent;

      const { data: existing, error: existingError } = await supabase
        .from('attendance_records')
        .select('id')
        .eq('school_id', SCHOOL_ID)
        .eq('student_id', item.studentId)
        .eq('session_id', sessionId)
        .eq('term_id', termId)
        .eq('class_id', classId)
        .maybeSingle();

      if (existingError) throw existingError;

      attendanceRows.push({
        id:
          existing?.id ||
          `att_${Date.now()}_${Math.random()
            .toString(36)
            .substring(2, 7)}`,
        school_id: SCHOOL_ID,
        session_id: sessionId,
        term_id: termId,
        class_id: classId,
        student_id: item.studentId,
        total_school_days: totalSchoolDays,
        days_present: daysPresent,
        days_absent: daysAbsent,
        updated_at: new Date().toISOString(),
      });
    }

    if (attendanceRows.length > 0) {
      const { error: saveError } = await supabase
        .from('attendance_records')
        .upsert(attendanceRows, { onConflict: 'id' });

      if (saveError) throw saveError;
    }

    return NextResponse.json({
      success: true,
      message: `Attendance saved successfully. Each day present earns ${MARKS_PER_DAY} marks.`,
      marksPerDay: MARKS_PER_DAY,
      savedCount: attendanceRows.length,
    });
  } catch (error) {
    console.error('Save attendance error:', error);

    return NextResponse.json(
      { error: 'Failed to save attendance' },
      { status: 500 }
    );
  }
}
