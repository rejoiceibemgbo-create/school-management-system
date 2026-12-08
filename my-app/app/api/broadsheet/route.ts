
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

type Row = Record<string, any>;

function calculateOverallGrade(score: number) {
  if (score >= 80) {
    return { grade: 'A', remark: 'Excellent' };
  }

  if (score >= 70) {
    return { grade: 'B', remark: 'Very Good' };
  }

  if (score >= 60) {
    return { grade: 'C', remark: 'Good' };
  }

  if (score >= 50) {
    return { grade: 'D', remark: 'Fair' };
  }

  if (score >= 40) {
    return { grade: 'E', remark: 'Poor' };
  }

  return { grade: 'F', remark: 'Very Poor' };
}

async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) return null;

  const session = await verifySessionToken(token);

  if (!session?.userId || session.schoolId !== SCHOOL_ID) {
    return null;
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, email, role, status, assigned_class_id, school_id')
    .eq('id', session.userId)
    .eq('school_id', SCHOOL_ID)
    .eq('status', 'active')
    .maybeSingle();

  if (error) {
    console.error('Broadsheet authentication database error:', error);
    throw error;
  }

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
    .filter((id): id is string => typeof id === 'string');

  if (assignedIds.length > 0) {
    return [...new Set(assignedIds)];
  }

  return user.assigned_class_id
    ? [user.assigned_class_id]
    : [];
}

export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in again.' },
        { status: 401 }
      );
    }

    const allowedRoles = [
      'super_admin',
      'school_admin',
      'head_teacher',
      'class_teacher',
    ];

    if (!allowedRoles.includes(user.role)) {
      return NextResponse.json(
        { error: 'You do not have permission to view broadsheets.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);

    const sessionId = searchParams.get('sessionId');
    const termId = searchParams.get('termId');
    const classId = searchParams.get('classId');

    if (!sessionId || !termId || !classId) {
      return NextResponse.json(
        { error: 'Missing session, term, or class.' },
        { status: 400 }
      );
    }

    if (user.role === 'class_teacher') {
      const assignedClassIds = await getTeacherClassIds(user);

      if (!assignedClassIds.includes(classId)) {
        return NextResponse.json(
          { error: 'You are not assigned to this class.' },
          { status: 403 }
        );
      }
    }

    const [
      classRes,
      sessionRes,
      termRes,
      schoolRes,
      subjectsRes,
      studentsRes,
      scoresRes,
      gradingRes,
    ] = await Promise.all([
      supabase
        .from('classes')
        .select('*')
        .eq('id', classId)
        .eq('school_id', SCHOOL_ID)
        .maybeSingle(),

      supabase
        .from('academic_sessions')
        .select('*')
        .eq('id', sessionId)
        .maybeSingle(),

      supabase
        .from('academic_terms')
        .select('*')
        .eq('id', termId)
        .maybeSingle(),

      supabase
        .from('schools')
        .select('*')
        .eq('id', SCHOOL_ID)
        .maybeSingle(),

      supabase
        .from('subjects')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .order('subject_order'),

      supabase
        .from('students')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .eq('status', 'active')
        .order('last_name'),

      supabase
        .from('scores')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .eq('session_id', sessionId)
        .eq('term_id', termId),

      supabase
        .from('grading_scale')
        .select('*')
        .order('min_score'),
    ]);

    const results = [
      classRes,
      sessionRes,
      termRes,
      schoolRes,
      subjectsRes,
      studentsRes,
      scoresRes,
      gradingRes,
    ];

    for (const result of results) {
      if (result.error) throw result.error;
    }

    if (!classRes.data || !sessionRes.data || !termRes.data) {
      return NextResponse.json(
        { error: 'Class, session, or term not found.' },
        { status: 404 }
      );
    }

    const subjects = (subjectsRes.data || []).map((subject) => ({
      id: subject.id,
      name: subject.name,
      code: subject.code || subject.name,
      order: subject.subject_order,
    }));

    const students = studentsRes.data || [];
    const scores = scoresRes.data || [];
    const gradingScale = gradingRes.data || [];

    const rows = students.map((student) => {
      const studentScores = scores.filter(
        (score) => score.student_id === student.id
      );

      const subjectScores: Record<string, number | null> = {};

      subjects.forEach((subject) => {
        const score = studentScores.find(
          (item) => item.subject_id === subject.id
        );

        subjectScores[subject.id] =
          score?.overall_total !== null &&
          score?.overall_total !== undefined
            ? Number(score.overall_total)
            : null;
      });

      const recordedScores = studentScores.filter(
        (score) =>
          score.overall_total !== null &&
          score.overall_total !== undefined
      );

      const totalScore = recordedScores.reduce(
        (sum, score) => sum + Number(score.overall_total || 0),
        0
      );

      const averageScore = recordedScores.length
        ? Number((totalScore / recordedScores.length).toFixed(2))
        : 0;

      const overallGrade = calculateOverallGrade(averageScore);

      return {
        studentId: student.id,
        admissionNumber: student.admission_number || '',
        studentName: `${student.last_name || ''} ${
          student.first_name || ''
        } ${student.middle_name || ''}`.trim(),
        gender: student.gender || '',
        subjectScores,
        totalScore,
        averageScore,
        overallGrade: overallGrade.grade,
        overallRemark: overallGrade.remark,
        passedCount: recordedScores.filter(
          (score) => Number(score.overall_total) >= 40
        ).length,
        failedCount: recordedScores.filter(
          (score) => Number(score.overall_total) < 40
        ).length,
      };
    });

    rows.sort(
      (a, b) =>
        b.averageScore - a.averageScore ||
        b.totalScore - a.totalScore
    );

    let previousAverage: number | null = null;
    let currentPosition = 0;

    const rankedRows = rows.map((row, index) => {
      if (row.averageScore !== previousAverage) {
        currentPosition = index + 1;
        previousAverage = row.averageScore;
      }

      return {
        ...row,
        position: currentPosition,
      };
    });

    const classAverage = rows.length
      ? Number(
          (
            rows.reduce((sum, row) => sum + row.averageScore, 0) /
            rows.length
          ).toFixed(2)
        )
      : 0;

    const passedOverall = rows.filter(
      (row) => row.averageScore >= 40
    ).length;

    const statistics = {
      totalStudents: rows.length,
      classAverage,
      highestAverage: rows.length
        ? Math.max(...rows.map((row) => row.averageScore))
        : 0,
      lowestAverage: rows.length
        ? Math.min(...rows.map((row) => row.averageScore))
        : 0,
      passedOverall,
      failedOverall: rows.length - passedOverall,
      overallPassRate: rows.length
        ? Number(((passedOverall / rows.length) * 100).toFixed(2))
        : 0,
    };

    const school = schoolRes.data;

    return NextResponse.json({
      class: classRes.data,
      session: sessionRes.data,
      term: termRes.data,

      className: classRes.data.name,
      sessionName: sessionRes.data.name,
      termName: termRes.data.name,

      school: school
        ? {
            id: school.id,
            name: school.name,
            motto: school.motto,
            address: school.address,
            phone: school.phone,
            email: school.email,
            logoUrl: school.logo_url,
            headTeacher: school.head_teacher,
          }
        : null,

      subjects,
      rows: rankedRows,

      statistics,
      stats: {
        totalStudents: statistics.totalStudents,
        classAverage: statistics.classAverage,
        highestAverage: statistics.highestAverage,
        lowestAverage: statistics.lowestAverage,
        overallPassRate: statistics.overallPassRate,
      },
    });
  } catch (error) {
    console.error('Fetch broadsheet error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch broadsheet. Please check the server logs.' },
      { status: 500 }
    );
  }
}
