
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

const VIEW_ROLES = [
  'super_admin',
  'school_admin',
  'head_teacher',
  'class_teacher',
];

type Row = Record<string, any>;

async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) return null;

  const session = await verifySessionToken(token);

  if (!session?.userId || session.schoolId !== SCHOOL_ID) {
    return null;
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, full_name, role, status, school_id, assigned_class_id')
    .eq('id', session.userId)
    .eq('school_id', SCHOOL_ID)
    .eq('status', 'active')
    .maybeSingle();

  if (error || !user) return null;

  return user;
}

async function getTeacherClassIds(user: {
  id: string;
  assigned_class_id?: string | null;
}) {
  const { data: assignments, error } = await supabase
    .from('teacher_class_assignments')
    .select('class_id')
    .eq('school_id', SCHOOL_ID)
    .eq('teacher_id', user.id);

  if (error) throw error;

  const assignedIds = (assignments || [])
    .map((item) => item.class_id)
    .filter(
      (id): id is string =>
        typeof id === 'string' && id.length > 0
    );

  if (assignedIds.length > 0) {
    return [...new Set(assignedIds)];
  }

  // Support older single-class assignments.
  if (user.assigned_class_id) {
    const { error: insertError } = await supabase
      .from('teacher_class_assignments')
      .upsert(
        {
          school_id: SCHOOL_ID,
          teacher_id: user.id,
          class_id: user.assigned_class_id,
        },
        { onConflict: 'school_id,teacher_id,class_id' }
      );

    if (insertError) throw insertError;

    return [user.assigned_class_id];
  }

  // Support older class records.
  const { data: legacyClasses, error: legacyError } = await supabase
    .from('classes')
    .select('id')
    .eq('school_id', SCHOOL_ID)
    .eq('class_teacher_id', user.id);

  if (legacyError) throw legacyError;

  const legacyIds = (legacyClasses || []).map((item) => item.id);

  if (legacyIds.length > 0) {
    const legacyAssignments = legacyIds.map((classId) => ({
      school_id: SCHOOL_ID,
      teacher_id: user.id,
      class_id: classId,
    }));

    const { error: insertError } = await supabase
      .from('teacher_class_assignments')
      .upsert(legacyAssignments, {
        onConflict: 'school_id,teacher_id,class_id',
      });

    if (insertError) throw insertError;
  }

  return legacyIds;
}

export async function GET(request: NextRequest) {
  try {
    // 1. Authenticate the user.
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in again.' },
        { status: 401 }
      );
    }

    if (!VIEW_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'You do not have permission to view the dashboard.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const sessionId = searchParams.get('sessionId');
    const termId = searchParams.get('termId');
    const classId = searchParams.get('classId');

    // 2. Determine which classes the user is allowed to view.
    let allowedClassIds: string[] | null = null;

    if (user.role === 'class_teacher') {
      allowedClassIds = await getTeacherClassIds(user);

      if (
        classId &&
        classId !== 'all' &&
        !allowedClassIds.includes(classId)
      ) {
        return NextResponse.json(
          { error: 'You are not assigned to this class.' },
          { status: 403 }
        );
      }
    }

    // 3. Fetch school data.
    const [
      sessionsRes,
      termsRes,
      studentsRes,
      classesRes,
      usersRes,
      subjectsRes,
      scoresRes,
      attendanceRes,
    ] = await Promise.all([
      supabase
        .from('academic_sessions')
        .select('*')
        .order('name'),

      supabase
        .from('academic_terms')
        .select('*')
        .order('name'),

      supabase
        .from('students')
        .select('*')
        .eq('school_id', SCHOOL_ID),

      supabase
        .from('classes')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .order('class_order'),

      supabase
        .from('users')
        .select('id, full_name, role')
        .eq('school_id', SCHOOL_ID),

      supabase
        .from('subjects')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .order('subject_order'),

      supabase
        .from('scores')
        .select('*')
        .eq('school_id', SCHOOL_ID),

      supabase
        .from('attendance_records')
        .select('*')
        .eq('school_id', SCHOOL_ID),
    ]);

    for (const result of [
      sessionsRes,
      termsRes,
      studentsRes,
      classesRes,
      usersRes,
      subjectsRes,
      scoresRes,
      attendanceRes,
    ]) {
      if (result.error) throw result.error;
    }

    const sessions: Row[] = sessionsRes.data || [];
    const terms: Row[] = termsRes.data || [];
    const allStudents: Row[] = studentsRes.data || [];
    const allClasses: Row[] = classesRes.data || [];
    const allUsers: Row[] = usersRes.data || [];
    const subjects: Row[] = subjectsRes.data || [];
    const allScores: Row[] = scoresRes.data || [];
    const allAttendance: Row[] = attendanceRes.data || [];

    // 4. Restrict all class-related dashboard data.
    let classes = allClasses;
    let students = allStudents;
    let users = allUsers;
    let visibleScores = allScores;
    let visibleAttendance = allAttendance;

    if (allowedClassIds !== null) {
      classes = classes.filter((cls) =>
        allowedClassIds!.includes(cls.id)
      );

      students = students.filter((student) =>
        allowedClassIds!.includes(student.class_id)
      );

      visibleScores = visibleScores.filter((score) =>
        allowedClassIds!.includes(score.class_id)
      );

      visibleAttendance = visibleAttendance.filter((record) =>
        allowedClassIds!.includes(record.class_id)
      );

      // Do not expose the school-wide staff count to class teachers.
      users = users.filter((item) => item.id === user.id);
    }

    if (classId && classId !== 'all') {
      classes = classes.filter((cls) => cls.id === classId);

      students = students.filter(
        (student) => student.class_id === classId
      );

      visibleScores = visibleScores.filter(
        (score) => score.class_id === classId
      );

      visibleAttendance = visibleAttendance.filter(
        (record) => record.class_id === classId
      );
    }

    // 5. Determine active session and term.
    const activeSession = sessionId
      ? sessions.find((s) => s.id === sessionId)
      : sessions.find((s) => s.is_current) || sessions[0];

    const activeTerm = termId
      ? terms.find((t) => t.id === termId)
      : terms.find((t) => t.is_current) || terms[0];

    const currentSessionId = activeSession?.id || '';
    const currentTermId = activeTerm?.id || '';

    // 6. Student statistics.
    const totalStudents = students.length;

    const totalActiveStudents = students.filter(
      (student) => student.status === 'active'
    ).length;

    const totalClasses = classes.length;

    const totalTeachers = users.filter(
      (item) => String(item.role || '').includes('teacher')
    ).length;

    const totalSubjects = subjects.length;

    // 7. Scores for selected session and term.
    const sessionScores = visibleScores.filter(
      (score) => score.session_id === currentSessionId
    );

    const filteredScores = sessionScores.filter(
      (score) => score.term_id === currentTermId
    );

    const studentsWithScoreIds = new Set(
      filteredScores.map((score) => score.student_id)
    );

    const studentsWithCompletedResults = studentsWithScoreIds.size;

    // 8. Overall average and pass rate.
    let overallAverage = 0;
    let overallPassRate = 0;

    if (filteredScores.length > 0) {
      const sum = filteredScores.reduce(
        (acc, score) => acc + Number(score.overall_total || 0),
        0
      );

      overallAverage = Number(
        (sum / filteredScores.length).toFixed(1)
      );

      const passedCount = filteredScores.filter(
        (score) => Number(score.overall_total || 0) >= 40
      ).length;

      overallPassRate = Number(
        ((passedCount / filteredScores.length) * 100).toFixed(1)
      );
    }

    // 9. Chart 1: Student population by class.
    const populationByClass = classes.map((cls) => ({
      className: cls.name,
      count: students.filter(
        (student) =>
          student.class_id === cls.id &&
          student.status === 'active'
      ).length,
    }));

    // 10. Chart 2: Performance by subject.
    const performanceBySubject = subjects.map((subject) => {
      const subScores = filteredScores.filter(
        (score) => score.subject_id === subject.id
      );

      const avg = subScores.length
        ? Number(
            (
              subScores.reduce(
                (acc, score) =>
                  acc + Number(score.overall_total || 0),
                0
              ) / subScores.length
            ).toFixed(1)
          )
        : 0;

      return {
        subjectName: subject.name,
        code: subject.code,
        average: avg,
        totalEntries: subScores.length,
      };
    });

    // 11. Chart 3: Performance by class.
    const performanceByClass = classes.map((cls) => {
      const classScores = sessionScores.filter(
        (score) =>
          score.term_id === currentTermId &&
          score.class_id === cls.id
      );

      const avg = classScores.length
        ? Number(
            (
              classScores.reduce(
                (acc, score) =>
                  acc + Number(score.overall_total || 0),
                0
              ) / classScores.length
            ).toFixed(1)
          )
        : 0;

      return {
        className: cls.name,
        average: avg,
      };
    });

    // 12. Chart 4: Grade distribution.
    const gradeDistribution: Record<string, number> = {
      A: 0,
      B: 0,
      C: 0,
      D: 0,
      E: 0,
      F: 0,
    };

    for (const score of filteredScores) {
      const grade = score.grade || '';

      if (grade) {
        gradeDistribution[grade] =
          (gradeDistribution[grade] || 0) + 1;
      }
    }

    // 13. Chart 5: Performance across terms.
    const termlyPerformance = terms
      .filter((term) => term.session_id === currentSessionId)
      .map((term) => {
        const termScores = sessionScores.filter(
          (score) => score.term_id === term.id
        );

        const avg = termScores.length
          ? Number(
              (
                termScores.reduce(
                  (acc, score) =>
                    acc + Number(score.overall_total || 0),
                  0
                ) / termScores.length
              ).toFixed(1)
            )
          : 0;

        return {
          termName: term.name,
          average: avg,
        };
      });

    // 14. Attendance statistics.
    const attendanceRecords = visibleAttendance.filter(
      (record) =>
        record.session_id === currentSessionId &&
        record.term_id === currentTermId
    );

    let avgAttendanceRate = 100;

    if (attendanceRecords.length > 0) {
      const totalDays = attendanceRecords.reduce(
        (acc, record) =>
          acc + Number(record.total_school_days || 0),
        0
      );

      const presentDays = attendanceRecords.reduce(
        (acc, record) =>
          acc + Number(record.days_present || 0),
        0
      );

      avgAttendanceRate =
        totalDays > 0
          ? Number(((presentDays / totalDays) * 100).toFixed(1))
          : 100;
    }

    // 15. Format data for the frontend.
    const formattedSessions = sessions.map((session) => ({
      ...session,
      isCurrent: session.is_current,
    }));

    const formattedTerms = terms.map((term) => ({
      ...term,
      sessionId: term.session_id,
      isCurrent: term.is_current,
    }));

    const formattedClasses = classes.map((cls) => ({
      id: cls.id,
      schoolId: cls.school_id,
      name: cls.name,
      arm: cls.arm || '',
      category: cls.category,
      order: cls.class_order,
      classTeacherId: cls.class_teacher_id,
      capacity: cls.capacity,
    }));

    // 16. Return dashboard data.
    return NextResponse.json({
      kpis: {
        totalStudents,
        totalActiveStudents,
        totalClasses,
        totalTeachers,
        totalSubjects,
        studentsWithCompletedResults,
        classAverage: overallAverage,
        overallPassRate,
        averageAttendanceRate: avgAttendanceRate,
      },
      charts: {
        populationByClass,
        performanceBySubject,
        performanceByClass,
        gradeDistribution,
        termlyPerformance,
      },
      activeSession: activeSession
        ? { ...activeSession, isCurrent: activeSession.is_current }
        : null,
      activeTerm: activeTerm
        ? {
            ...activeTerm,
            sessionId: activeTerm.session_id,
            isCurrent: activeTerm.is_current,
          }
        : null,
      sessions: formattedSessions,
      terms: formattedTerms,
      classes: formattedClasses,
    });
  } catch (error) {
    console.error('Dashboard fetch error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch dashboard data' },
      { status: 500 }
    );
  }
}
